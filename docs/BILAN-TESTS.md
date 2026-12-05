# Bilan des tests : terminé, simulé, réel, action humaine

Mis à jour après chaque étape. Dernière mise à jour : étape « parcours sécurisé Groq/Hunter + préparation du test réel OpenStreetMap ».

**Légende.** ✅ terminé · 🧪 **simulé** (faux `fetch`, base locale PGlite : aucun service externe appelé) · 🌐 **réel** (service externe réellement appelé) · 👤 **action humaine** nécessaire.

## Suite automatique
- Dernière exécution complète : **100 fichiers réussis, 1538 tests réussis, 10 ignorés, 0 échec** (commit `703a995`). Les tests réels sont **ignorés par défaut** (`REAL_OSM=1` requis).
- Depuis : +7 tests (connexion Groq/Hunter) ; à relancer en bloc avant le prochain commit.

## 1. OpenStreetMap / Overpass
| Élément | Nature | État |
|---|---|---|
| Construction et échappement de la requête, lecture des éléments, priorité aux contacts | 🧪 simulé | ✅ |
| User-Agent identifié, une requête à la fois, 429/504 sans insister, instance suivante seulement si configurée | 🧪 simulé | ✅ |
| Cache : une 2e recherche identique n'envoie aucune requête, journalisée, annoncée dans l'assistant | 🧪 simulé | ✅ |
| Plafond : la 6e recherche distincte est bloquée avant tout appel (« Quota gratuit atteint … 5/5 ») | 🧪 simulé | ✅ |
| Attribution ODbL dans l'assistant et dans Prospector ; badge de source | 🧪 simulé (assistant) · rendu local de la page ✅ | ✅ |
| Variables Preview posées (`PROSPECTOR_PROVIDER`, plafond 5, cache 7 jours) | 🌐 configuration réelle Vercel | ✅ |
| **Requête réelle contre Overpass** (acceptée, lisible, entreprises réelles) | 🌐 réel | ⏳ **en attente** : test prêt (`tests/real-osm.test.ts`) ; l'accès réseau de l'environnement d'exécution à `overpass-api.de` a été autorisé (environnement `webai-osm-test`) mais le proxy ne l'a pas encore activé (jusqu'à 1 h) |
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
| `703a995` | READY, 401 « Authentification requise » sans identifiants (porte d'accès active) | aucune erreur d'exécution sur 3 h |
