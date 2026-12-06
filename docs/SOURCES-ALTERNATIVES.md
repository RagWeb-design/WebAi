# Sources d'entreprises : architecture de remplacement et qualification des alternatives

Décision (2026-12-06) : **arrêt des tentatives sur `overpass-api.de`** (connexion refusée depuis Vercel : `ECONNREFUSED`, voir `docs/BILAN-TESTS.md` § 0) ; **import CSV** pour les données réelles ; aucune autre instance n'est activée avant vérification de ses conditions et accord explicite. Sur le Preview, `PROSPECTOR_PROVIDER` est revenu à `fixture` (données de test, annoncées comme fictives).

## 1. Architecture : remplacer une source en un seul endroit
Tout passe par le **registre des sources** (`src/agents/prospector/provider-registry.ts`). L'assistant, Prospector et la page Configuration lisent ce registre ; aucun d'eux ne connaît une source en particulier.

Ajouter ou remplacer une source :
1. **Écrire le connecteur** : une classe qui implémente `PlacesProvider` (`search(query) → PlaceCandidate[]`), comme `src/agents/prospector/overpass-provider.ts`. Le connecteur reçoit son client HTTP par injection (tests sans réseau).
2. **Déclarer son identifiant** dans l'énumération `PROSPECTOR_PROVIDER` de `src/core/env.ts` (un test échoue si le registre et l'énumération divergent).
3. **Déclarer l'entrée du registre** : `label`, `kind` (`test` / `free` / `paid`), `realData`, `attribution` (licence), `notice` (texte affiché après une recherche), variables d'environnement, fabrique `create`.
4. **Plafond et cache** : envelopper la source dans `GuardedProvider` (cache de requête + plafond quotidien en base, arrêt propre « Quota gratuit atteint »). Rien d'autre à écrire.
5. **Basculer** : `PROSPECTOR_PROVIDER=<id>` dans Vercel (Preview). Retour arrière : `fixture`.

Règles garanties par le code et testées :
- une source de **test** (fictive) n'est jamais présentée comme réelle et ne peut pas être mélangée à des sources réelles (`FallbackProvider` la refuse) ;
- une chaîne de repli (`FallbackProvider`) ne bascule **que** sur une erreur passagère (indisponibilité, limite de débit) ; un quota atteint n'est **jamais** contourné par une autre source ;
- l'attribution de licence (ex. ODbL) s'affiche avec les résultats ; une source payante exige une confirmation explicite.
- Plusieurs instances d'un même service (Overpass) : `OVERPASS_ENDPOINTS` (liste séparée par des virgules, https), essayées **dans l'ordre**, une seule à la fois ; une instance suivante n'est essayée qu'après une erreur passagère.

## 2. Procédure de qualification d'une nouvelle source (avant toute activation)
Une source ne passe en Preview qu'après ces vérifications, **toutes** documentées dans ce fichier :
1. **Politique d'usage lue sur la page officielle** (pas un résumé tiers) : usage commercial autorisé ? limites (requêtes/jour, parallélisme) ? User-Agent exigé ? stockage et cache des résultats autorisés ? attribution ?
2. **Compatibilité avec une base de prospection** : peut-on enregistrer nom, téléphone, site ? pendant combien de temps ?
3. **Coût** : gratuit sans carte bancaire ? Aucune source qui exige un moyen de paiement.
4. **Joignabilité depuis Vercel** : connexion TLS depuis l'infrastructure Vercel (le diagnostic `ECONNREFUSED` observé sur `overpass-api.de` aurait été détecté ici).
5. **Qualité** : test sur 2 ou 3 villes cibles ; part de résultats avec téléphone ou site.
6. **Plafond conservateur** (`*_DAILY_REQUEST_CAP`) et cache ≥ 7 jours.
7. **Accord de l'agence**, puis un seul essai réel, résultat consigné.

## 3. Alternatives identifiées (aucune n'est activée)
Niveau de fiabilité : **[S]** relevé dans un extrait de recherche, **[?]** non vérifié. **Rien ci-dessous n'a été confirmé sur la page officielle.**

| Source | Coût | Points à vérifier (étape 2 ci-dessus) | Statut |
|---|---|---|---|
| **Autres instances Overpass publiques** (instances régionales ou communautaires listées sur le wiki OpenStreetMap, par exemple celles d'associations locales) | gratuit **[S]** | politique de chaque instance (la documentation générale indique que les instances publiques se protègent contre la surcharge, limitent par adresse IP et que l'usage commercial doit passer par un serveur auto-hébergé ou payant **[S]**) ; certaines sont décrites comme des instances de test pouvant être suspendues **[S]** ; joignabilité depuis Vercel | **À qualifier** : étapes 1 et 4 d'abord |
| **Overpass auto-hébergé** | coût d'infrastructure (serveur, stockage, mises à jour) | seule option clairement compatible avec un usage commercial et intensif **[S]** ; exige un hébergement : dépense à autoriser | **Non retenue pour l'instant** (dépense) |
| **Nominatim public** | gratuit | la politique décourage fortement les requêtes périodiques d'une application (« bulk geocoding ») et impose 1 requête/s au total **[S]** | **Exclue** pour de la prospection |
| **Foursquare Places** | crédit gratuit mensuel puis payant **[S]** | compte requis ; tarifs modifiés en 2026 ; conditions de stockage et d'attribution ; couverture Afrique **[?]** | À qualifier si l'agence crée un compte sans carte |
| **Jeux de données ouverts** (Overture Maps, FSQ OS Places) | gratuit **[S]** | fichiers de plusieurs Go : import hors plateforme, inadapté à Vercel Hobby ; licences **[?]** | Possible en import par lot hors ligne, puis CSV |
| **Annuaires et registres locaux** (chambre de commerce, registres nationaux, annuaires publics) | variable | conditions de réutilisation de chaque annuaire **[?]** ; le scraping d'annuaires est **exclu** (risque juridique) | À étudier pays par pays, exportation officielle puis **import CSV** |
| **Google Places** | payant | conditions de stockage restrictives **[S]** ; compte avec carte | **Exclue** (décision « solutions gratuites ») |

## 4. Import CSV : la voie réelle disponible aujourd'hui
Page Prospector → « Importer une liste d'entreprises (CSV) » : gratuit, sans service externe, mêmes règles que la recherche (doublons, exclusions, faits sourcés), aperçu sans écriture. Format et limites : `docs/IMPORT-CSV.md`.
