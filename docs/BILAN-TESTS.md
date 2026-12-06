# Bilan des tests : terminé, simulé, réel, action humaine

Mis à jour après chaque étape. Dernière mise à jour : étape « suppression de la route d'auto-test, import CSV, registre des sources, rotation de clé, Hunter de bout en bout » (2026-12-06).

**Légende.** ✅ terminé · 🧪 **simulé** (faux `fetch`, base locale PGlite : aucun service externe appelé) · 🌐 **réel** (service externe réellement appelé) · 👤 **action humaine** nécessaire.

## Suite automatique
- Dernière exécution complète : **108 fichiers (106 réussis, 1 ignoré, 1 échec), 1584 tests réussis, 11 ignorés, 1 échec**. L'échec était une règle de frontière de l'Auditeur qui reconnaissait par erreur une clé du nouveau registre des sources (`fixture: {`) : corrigé (clé entre guillemets) ; les deux fichiers concernés ont été relancés et passent (17/17). **La suite complète n'a pas été relancée une seconde fois après cette correction d'une ligne.**
- L'ignoré est `tests/real-osm.test.ts` (réseau) : **ne plus l'exécuter** tant qu'aucune instance Overpass n'est qualifiée (`docs/SOURCES-ALTERNATIVES.md`).
- Builds de production locaux réussis ; la route `/api/selftest/osm` n'apparaît plus dans la table des routes.

## 00. Étape du 2026-12-06
| Élément | Nature | État |
|---|---|---|
| **Suppression de la route d'auto-test** : code, signature, scripts, tests, exemption du proxy ; clé privée effacée ; 3 variables Vercel neutralisées (interrupteur à `false`, expiration passée, clé publique invalidée) | ✅ terminé · 🌐 variables Vercel modifiées | ✅ ; **suppression des 3 variables : 👤** (aucun outil de suppression de variable n'est disponible, à faire dans le tableau de bord) |
| Preview après suppression : l'ancienne URL ne répond plus 200 ; **derrière la garde générale, tout chemin inexistant répond 401 comme n'importe quelle route** (un 404 n'est visible qu'une fois connecté) | 🌐 réel | voir § « Vérification de la suppression » ci-dessous |
| `PROSPECTOR_PROVIDER` remis à `fixture` sur Preview (arrêt des tentatives sur `overpass-api.de`) | 🌐 configuration | ✅ |
| **Import CSV** : lecture, validation, aperçu sans écriture, import, doublons, exclusions, audit différable, limites | 🧪 simulé (base locale) | ✅ 11 + 3 tests |
| Import CSV dans un **vrai navigateur** (aperçu, import, ré-import = 0 nouveau, fichier invalide, 390/1280 px sans débordement) | 🧪 local (navigateur réel, base locale jetable) | ✅ |
| **Registre des sources** (remplacement en un seul endroit), chaîne de repli sans contournement de quota, correction de la recherche manuelle avec OpenStreetMap (elle échouait faute d'accès base) | 🧪 simulé | ✅ 6 tests |
| **Rotation de clé** : empreintes, clés révoquées refusées, diagnostics, page Configuration, script lisant la clé sur l'entrée standard | 🧪 simulé | ✅ 9 tests |
| **Jeu d'évaluation de l'interpréteur** (18 cas français) et script `eval-llm.ts` | 🧪 simulé (faux modèle) · 🌐 réel ⏳ après la pose de la clé | ✅ 5 tests |
| Règles : nombres en lettres (« une douzaine ») et lieux (« autour d'Abidjan »), gratuit | 🧪 simulé | ✅ 4 tests |
| **Bouton « Trouver l'e-mail » de bout en bout** : import → fiche → clic → quota → adresse enregistrée, adresses nominatives écartées, clé jamais affichée, bouton bloqué ensuite, domaine sans adresse = 0 crédit, 1/40 sur Configuration | 🧪 **faux Hunter local + vrai navigateur** | ✅ ; Hunter réel : ⏳ après validation du compte |
| « Tester la connexion » Hunter dans le navigateur (compteur lu, aucun crédit consommé) | 🧪 faux Hunter local + navigateur | ✅ |
| Adresse de l'API Hunter redéfinissable **seulement** hors Vercel et hors production, vers localhost | 🧪 simulé | ✅ |
| Liste Prospector : lien « Fiche contact », filtre d'origine (réelles / test : 11 + 6 = 17), libellés d'origine lisibles ; page Configuration : registre des sources ; 3 largeurs sans débordement | 🧪 navigateur local | ✅ |

## 000. Vérification de la suppression de la route d'auto-test (réel, Preview `ecaed13`)
- Requête sur `/api/selftest/osm` avec l'ancienne signature : **401 « Authentification requise »** (elle avait répondu 200 quand la route existait).
- Requête sur un chemin qui n'a jamais existé (`/api/chemin-qui-nexiste-pas`) : **401, réponse identique** (mêmes en-têtes, même corps).
- **Pourquoi pas 404 :** toute l'application est derrière la garde d'accès, qui répond 401 à tout chemin avant que le routage ne décide s'il existe. Un 404 n'est observable qu'une fois connecté (identifiants Basic) ; l'ancienne route, elle, ne peut plus répondre 200 : le code est supprimé du dépôt, la table des routes du build ne la contient plus, la clé privée est détruite et la clé publique invalidée.
- Reste à faire par vous : supprimer les 3 variables Vercel `SELFTEST_*` (Preview).

## 0. Auto-test OpenStreetMap signé sur le Preview (route temporaire) : résultat RÉEL

Route `GET /api/selftest/osm` (Preview seulement ; signature Ed25519 à usage unique ; clé publique en variable Sensitive, **clé privée jamais transmise** ; expiration `2026-12-06T01:29:49Z` ; plafond 5 ; aucun prospect ni tâche créés ; rapport sans donnée d'entreprise).

| Étape | Nature | Résultat |
|---|---|---|
| Déploiement `12e2db5` / `fca925a` READY ; route ouverte en Preview, protégée par signature | 🌐 réel | ✅ |
| `status` : plafond effectif **5**, cache **7 jours** lus depuis la vraie configuration Preview | 🌐 réel | ✅ `0/5` |
| Signature Ed25519 acceptée, usage unique appliqué, garde générale intacte (autres routes 401) | 🌐 réel + 🧪 | ✅ |
| `search 1` : **vraie requête Overpass** (restaurants, Conakry, GN) | 🌐 réel | ❌ **échec** : `Réseau indisponible` après 1,35 s, **avant toute réponse HTTP** ; classée « erreur passagère », sans insister ; quota consommé : 1/5 |
| `net` : diagnostic DNS + TLS depuis Vercel (iad1), **sans requête HTTP ni quota** | 🌐 réel | `overpass-api.de` : DNS ✅ (4 adresses), TLS ❌ **`ECONNREFUSED`** (port 443 refusé) ; hôte de contrôle `registry.npmjs.org` : DNS ✅, TLS ✅ (TLS 1.2) |
| `cache` (7 jours), `cap` (6e recherche bloquée), attribution sur données réelles | 🌐 réel | ⛔ **non exécutés** : le cache n'a rien à mémoriser après un échec, et le plafond n'est pas atteint (1/5) ; relancer ne ferait que consommer des requêtes. Ces comportements restent validés en 🧪 simulé |

**Diagnostic précis.** Ce n'est pas un défaut de WebAI : la résolution DNS fonctionne et un hôte de contrôle est joignable depuis la même exécution Vercel, mais `overpass-api.de:443` **refuse la connexion** (`ECONNREFUSED`) depuis l'infrastructure Vercel. Même symptôme observé depuis l'environnement de développement (connexion réinitialisée). Causes possibles, non départagées : indisponibilité ou surcharge de l'instance publique (une discussion communautaire récente signale des problèmes de performance), ou blocage des plages d'adresses de centres de données. Aucune nouvelle tentative n'a été faite (consigne : ne pas multiplier).

**Protections conservées** : la route reste fermée par signature, Preview seulement, expiration automatique à 01:29:49 UTC, plafond 5 (1 consommé aujourd'hui, remise à zéro le 2026-12-07 00:00 UTC). La route n'a pas été supprimée car la validation n'a pas eu lieu : elle sera retirée (code, clé publique, interrupteur, expiration) à votre demande ou à la validation d'une instance alternative.

## 1. OpenStreetMap / Overpass
| Élément | Nature | État |
|---|---|---|
| Construction et échappement de la requête, lecture des éléments, priorité aux contacts | 🧪 simulé | ✅ |
| User-Agent identifié, une requête à la fois, 429/504 sans insister, instance suivante seulement si configurée | 🧪 simulé | ✅ |
| Cache : une 2e recherche identique n'envoie aucune requête, journalisée, annoncée dans l'assistant | 🧪 simulé | ✅ |
| Plafond : la 6e recherche distincte est bloquée avant tout appel (« Quota gratuit atteint … 5/5 ») | 🧪 simulé | ✅ |
| Attribution ODbL dans l'assistant et dans Prospector ; badge de source | 🧪 simulé (assistant) · rendu local de la page ✅ | ✅ |
| Variables Preview posées (`PROSPECTOR_PROVIDER`, plafond 5, cache 7 jours) | 🌐 configuration réelle Vercel | ✅ |
| **Requête réelle contre Overpass** (acceptée, lisible, entreprises réelles) | 🌐 réel | ❌ **échec constaté sur le Preview** (voir § 0). Précédemment : ⛔ bloqué, non exécuté : test prêt (`REAL_OSM=1 npx vitest run tests/real-osm.test.ts`). L'hôte `overpass-api.de` est autorisé dans l'environnement `webai-osm-test` (approuvé) ; le proxy accepte la connexion (`CONNECT … 200`) mais la sortie réinitialise l'échange TLS (`ws_closed_mid_exchange`), constaté sur ~15 min de tentatives. Cause non établie : propagation du réglage (jusqu'à 1 h annoncée) ou indisponibilité de l'instance publique. Une nouvelle tentative est à faire plus tard. |
| Même scénario **sur le déploiement Preview** (Vercel → Overpass, compteur du vrai Supabase) | 🌐 réel | 👤 **nécessite votre authentification** : voir `docs/PREVIEW-RUNBOOK.md` § 2 bis |

## 2. Groq et Hunter
| Élément | Nature | État |
|---|---|---|
| Interpréteur : règles d'abord, modèle en complément, validation, repli, quotas, confidentialité | 🧪 simulé | ✅ |
| Client « chat/completions » compatible, clé jamais dans une erreur | 🧪 simulé | ✅ |
| Hunter : plafond 50, compteur réel lu avant/après, fail-closed, filtrage, exclusion | 🧪 simulé | ✅ |
| Bouton « Trouver l'e-mail » : parcours complet (clic → quota → recherche → base → trace humaine) | 🧪 simulé | ✅ |
| Bouton « Tester la connexion » Groq / Hunter (liste des modèles, compteur de crédits ; clé jamais affichée) | 🧪 simulé | ✅ |
| Création des comptes et pose des clés dans Vercel | 👤 | à faire par vous (`docs/COMPTES-GRATUITS.md`) |
| Appel réel à Groq / Hunter | 🌐 réel | ⏳ après la pose des clés ; premier test = bouton « Tester la connexion » (gratuit) |

## 3. E-mail (Resend, SES, Brevo)
| Élément | Nature | État |
|---|---|---|
| Émetteur Resend : refus de la prospection à froid, quotas, clé d'idempotence, aucun envoi réel | 🧪 simulé | ✅ |
| Demandes de support SES et Brevo | rédigées, 4 champs à compléter | 👤 à envoyer par vous |

## 4. Quotas et historique
| Élément | Nature | État |
|---|---|---|
| Portées global / client / utilisateur / abonnement, fournisseur, historique, coût estimé, budget bloquant | 🧪 simulé (base locale) | ✅ |
| Affichage « Consommation » et « Historique » sur `/configuration` | rendu local ✅ ; Preview 👤 | ✅ / 👤 |

## 5. Déploiements Preview
| Commit | Statut | Erreurs |
|---|---|---|
| `d6228f4` | READY | aucune |
| `d240e82` | READY (boutons « Tester la connexion » inclus) | aucune |
| `703a995` | READY, 401 « Authentification requise » sans identifiants (porte d'accès active) | aucune erreur d'exécution sur 3 h |
