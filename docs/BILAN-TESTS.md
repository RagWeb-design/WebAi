# Bilan des tests : terminé, simulé, réel, action humaine

Mis à jour après chaque étape. Dernière mise à jour : étape « parcours sécurisé Groq/Hunter + préparation du test réel OpenStreetMap ».

**Légende.** ✅ terminé · 🧪 **simulé** (faux `fetch`, base locale PGlite : aucun service externe appelé) · 🌐 **réel** (service externe réellement appelé) · 👤 **action humaine** nécessaire.

## Suite automatique
- Dernière exécution complète (commit `7715e74` + documentation) : **102 fichiers (101 réussis, 1 ignoré), 1547 tests réussis, 11 ignorés, 0 échec**. L'ignoré est `tests/real-osm.test.ts` (réseau) : il ne s'exécute que sur demande (`REAL_OSM=1`).
- Build de production local réussi ; Preview `d240e82` READY.

## 1. OpenStreetMap / Overpass
| Élément | Nature | État |
|---|---|---|
| Construction et échappement de la requête, lecture des éléments, priorité aux contacts | 🧪 simulé | ✅ |
| User-Agent identifié, une requête à la fois, 429/504 sans insister, instance suivante seulement si configurée | 🧪 simulé | ✅ |
| Cache : une 2e recherche identique n'envoie aucune requête, journalisée, annoncée dans l'assistant | 🧪 simulé | ✅ |
| Plafond : la 6e recherche distincte est bloquée avant tout appel (« Quota gratuit atteint … 5/5 ») | 🧪 simulé | ✅ |
| Attribution ODbL dans l'assistant et dans Prospector ; badge de source | 🧪 simulé (assistant) · rendu local de la page ✅ | ✅ |
| Variables Preview posées (`PROSPECTOR_PROVIDER`, plafond 5, cache 7 jours) | 🌐 configuration réelle Vercel | ✅ |
| **Requête réelle contre Overpass** (acceptée, lisible, entreprises réelles) | 🌐 réel | ⛔ **bloqué, non exécuté** : test prêt (`REAL_OSM=1 npx vitest run tests/real-osm.test.ts`). L'hôte `overpass-api.de` est autorisé dans l'environnement `webai-osm-test` (approuvé) ; le proxy accepte la connexion (`CONNECT … 200`) mais la sortie réinitialise l'échange TLS (`ws_closed_mid_exchange`), constaté sur ~15 min de tentatives. Cause non établie : propagation du réglage (jusqu'à 1 h annoncée) ou indisponibilité de l'instance publique. Une nouvelle tentative est à faire plus tard. |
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
