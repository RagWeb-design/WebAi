# Website Auditor (agent 2)

Analyse la présence en ligne de chaque prospect et prépare, pour les agents suivants, des données exploitables :
note sur 100, problèmes avec preuves et recommandations, classification et priorité commerciale. Il ne crée aucune
infrastructure et ne possède aucune clé d'infrastructure.

## Flux

```
Prospector → prospect enregistré + tâche `audit`
   → Auditor réclame la tâche (rôle app_prospecting)
   → détection du site → analyse (réseau sûr + Chromium) → notation → enregistrement
   → prospect « analysé » + (si opportunité) tâche `research` pour l'agent 3
```

- **Idempotence :** une tâche produit au plus un audit (`audits.job_id` unique). Rejouer une tâche après une panne ne
  refait rien si son audit existe. Un audit récent du même site (24 h par défaut, `AUDITOR_FRESHNESS_HOURS`) est réutilisé.
- **Erreurs passagères** (délai, DNS temporaire, coupure) : nouvel essai (3 tentatives par défaut) avant de conclure.
  À la dernière tentative, « inaccessible » est enregistré, jamais comme une mauvaise note.
- **Isolation :** une tâche en échec ne bloque pas les autres. Un runner ne réclame que les étapes dont il a un agent.
- **Prospects refusés ou exclus :** leur site n'est plus contacté.

## Modules d'analyse

| Module | Ce qui est observé |
|---|---|
| Détection | Site présent ou non, URL finale, code HTTP, redirections, DNS, SSL, délais. Une page Facebook n'est pas un site. |
| Design | Balisage moderne ou obsolète, structure, navigation, contraste, palette, lisibilité, appels à l'action, services. |
| Mobile | Balise viewport, débordement horizontal, taille du texte, zones tactiles, images, menu, règles responsive. Viewports 375, 768 et 1366 px. |
| Performance | Délai serveur, compression, poids total, requêtes, images lourdes, ressources bloquantes, formats, cache. |
| SEO | Title, meta description, H1/H2/H3, ALT, canonical, robots.txt, sitemap, indexabilité, liens internes cassés, langue. |
| Confiance | HTTPS, téléphone, adresse, moyens de contact, WhatsApp, présentation, services, mentions légales, confidentialité, témoignages. |

Le « design » est mesuré par des indicateurs objectifs. La qualité visuelle ne se calcule pas : la capture d'écran
reste à regarder par un humain avant tout message.

## Notation (grille `audit-rubric-1.1.0`)

| Catégorie | Poids |
|---|---|
| Design et expérience utilisateur | 25 |
| Adaptation mobile | 20 |
| Performance | 20 |
| SEO | 15 |
| Confiance et informations commerciales | 20 |

- Chaque contrôle vaut un poids dans sa catégorie (la somme fait 100) et donne `pass` (1), `partial` (0,5), `fail` (0) ou
  `unknown` (**exclu du calcul**, jamais compté comme un échec).
- Une catégorie n'est notée que si au moins 40 % de ses poids sont vérifiés ; sinon elle est « non évaluée »
  (affichée hachurée dans l'interface).
- La note globale est la moyenne pondérée des catégories évaluées, **renormalisée**. Elle n'existe que si au moins 35
  points de pondération sont évalués. Mêmes observations, même note : le calcul est déterministe.
- **Confiance :** élevée (≥ 90 points évalués, aucune catégorie faible), moyenne (≥ 55), faible sinon. Une page rendue par
  JavaScript est toujours en confiance faible.
- **Absence d'information :** elle n'est comptée comme un défaut que si elle a pu être vérifiée. Page de contact repérée
  mais non explorée, page rendue par JavaScript, accès refusé : le contrôle est `unknown`.

## Classification et priorité

| Classification | Condition |
|---|---|
| `EXCELLENT` | note ≥ 85, aucun problème critique, confiance suffisante |
| `GOOD` | 70 à 84 (même règle) |
| `NEEDS_IMPROVEMENT` | 45 à 69, ou site bon avec un problème critique |
| `POOR` | < 45 |
| `NO_WEBSITE` | aucun site détecté, ou page de réseau social seule |
| `UNREACHABLE` | inaccessible, accès interdit par robots.txt, ou analyse impossible (preuves insuffisantes) |

Un verdict positif exige des preuves : avec une confiance faible, l'analyse est jugée impossible plutôt que « bonne ».

**Verrous contre un verdict positif trompeur** (grille 1.1.0). Même avec une note ≥ 70, un site n'est ni `GOOD` ni
`EXCELLENT` (il devient `NEEDS_IMPROVEMENT`) dans deux cas :

- **page quasi vide** : moins de 50 mots **et** au moins deux constats graves qui en découlent (pas de H1, de menu, de
  structure, d'appel à l'action, de coordonnées…). Une page courte mais bien construite n'est pas concernée ;
- **trop de problèmes graves distincts** : 3 problèmes majeurs ou critiques indépendants ou plus.

**Faits racines.** Plusieurs constats peuvent n'être que les conséquences d'un même fait (page quasi vide ; « aucun
téléphone » est contenu dans « aucun moyen de contact »). Le constat dérivé reste affiché dans le rapport avec la mention
« Conséquence de … » (champ `rootId` dans `problems`), mais il compte pour **un seul** problème dans la priorité
commerciale et dans les verrous ci-dessus. Les problèmes indépendants (title, méta-description, HTTPS…) ne sont jamais
regroupés. Code : `src/agents/website-auditor/finding-roots.ts`.

**Preuves conservées** (`tech.evidence`, aucun champ de base de données supplémentaire) : titre de la page, textes des H1
et leur nombre réel, plan des titres (40 entrées au plus), 300 premiers caractères du texte, SHA-256 du HTML reçu, mode
de rendu (`static_html_browser_no_js`, `static_html` ou `local_snapshot`, JavaScript jamais exécuté). Textes normalisés
(caractères invisibles retirés, espaces repliés, NFC) et plafonnés : environ 10 Ko au maximum. Code : `evidence.ts`.
Les audits antérieurs à la grille 1.1.0 ne sont jamais recalculés et n'ont pas ces preuves.

**Priorité commerciale** (indépendante de la note, formule `priority-1.1.0`) : score d'opportunité de 0 à 100 =
base selon la classification (aucun site 90, très insuffisant 80, à améliorer 50 + 5 par problème DISTINCT majeur ou critique
jusqu'à 70, bon 20, excellent 5, site cassé constaté 70, analyse impossible 15), moins 25 sans moyen de contact public,
moins 10 si le secteur est incertain, plus 5 avec un téléphone public. Seuils : ≥ 80 très élevée, ≥ 60 élevée,
≥ 35 moyenne, sinon faible. Les raisons sont enregistrées et affichées.

## Sécurité

- **SSRF :** destinations validées avant connexion puis après résolution DNS, à chaque redirection. Refus : adresses
  privées, loopback, link-local (dont 169.254.169.254), CGNAT, multicast, réservées, IPv6 équivalentes (mappées IPv4,
  NAT64, 6to4, ULA), noms internes (`localhost`, `.local`, `.internal`…), schémas autres que http(s), identifiants dans
  l'URL, ports autres que 80 et 443. Une réponse DNS mixte est refusée. La connexion se fait sur l'adresse validée :
  pas de fenêtre pour un DNS rebinding.
- **Chromium ne se connecte à rien lui-même.** Chaque requête est interceptée et servie par le client sécurisé.
- **Aucun code du site n'est exécuté :** JavaScript est désactivé, pas de service worker. Conséquence assumée : une
  application entièrement rendue par JavaScript apparaît vide et est signalée « non évaluable ».
- **Limites :** délai par requête (15 s) et par audit (90 s), taille décodée (3 Mo, protège des bombes de décompression),
  4 pages explorées, 12 liens vérifiés (internes seulement : aucune requête vers des sites tiers), 120 sous-ressources.
- **Respect des sites :** robots.txt respecté, identification honnête (`AIWebAgencyAuditBot`), cadence de 300 ms,
  aucun contournement de CAPTCHA, d'authentification ou de protection, aucun cookie.
- **Pas de clé d'infrastructure** dans cet agent (vérifié par tests de frontières).

Limite connue : les requêtes du navigateur sont validées par le même client, mais l'adresse IP finale est épinglée par
requête, pas par session de navigateur. Comme Chromium ne se connecte jamais lui-même, ce risque est écarté.

## PageSpeed Insights (facultatif)

Désactivé. Pour l'activer : `AUDITOR_PSI_ENABLED=true` et `PAGESPEED_API_KEY`. Il apporte le score Lighthouse et les
Core Web Vitals. L'API est gratuite dans ses quotas, mais elle fait contacter le site par Google : décision de l'agence.
Sans lui, les Core Web Vitals sont déclarés indisponibles, jamais estimés.

## Utilisation locale

```powershell
npx playwright-core install chromium   # une fois, pour le rendu (Windows, macOS, Linux)
npm run demo:auditor                   # démonstration hors ligne : sites fictifs locaux, aucun trafic externe
npm run dev                            # puis http://localhost:3000/auditor
npm run agent:audit -- --max 5         # audits en attente avec le réseau réel (protégé), serveur Next arrêté
```

`demo:auditor` associe huit prospects fictifs à des sites fictifs servis en local (moderne, ancien non responsive, lent,
noindex, page JavaScript, erreur 404, robots.txt restrictif, redirections), puis les audite avec un vrai Chromium.

## Limites

- Le positionnement Google n'est jamais affirmé : sans données de recherche, il est inconnu.
- Les délais sont mesurés depuis notre serveur, pas depuis la Guinée.
- Une application 100 % JavaScript n'est pas évaluable sans l'exécuter (ce que l'auditeur ne fait jamais).
- Le rendu n'est testé ici que sur des sites fictifs locaux. Aucun site réel n'a été audité.
