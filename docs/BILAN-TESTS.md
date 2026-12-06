# Bilan des tests : terminé, simulé, réel, action humaine

Mis à jour après chaque étape. Dernière mise à jour : étape « auto-test OpenStreetMap signé sur le Preview » (2026-12-06).

**Légende.** ✅ terminé · 🧪 **simulé** (faux `fetch`, base locale PGlite : aucun service externe appelé) · 🌐 **réel** (service externe réellement appelé) · 👤 **action humaine** nécessaire.

## Suite automatique
- Dernière exécution complète (commit `7715e74` + documentation) : **102 fichiers (101 réussis, 1 ignoré), 1547 tests réussis, 11 ignorés, 0 échec**. L'ignoré est `tests/real-osm.test.ts` (réseau) : il ne s'exécute que sur demande (`REAL_OSM=1`).
- Build de production local réussi ; Preview `d240e82` READY.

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
