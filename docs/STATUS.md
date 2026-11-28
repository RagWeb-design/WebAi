# État d'avancement

## Phase 1 · Fondation technique : terminée et testée

| Élément | État | Vérification |
|---|---|---|
| Next.js 16, React 19, Tailwind 4, TypeScript 5.9 strict | Construit | `npm run build` réussi |
| Structure des huit agents (`src/agents/*/definition.ts`) | Construit | `tests/agents.test.ts` |
| Contrat de tâches, idempotence, zonage des étapes | Construit | `tests/jobs.test.ts` |
| Statuts commerciaux et transitions | Construit | `tests/status.test.ts` |
| Garde d'environnement prospection / production | Construit | `tests/env-guard.test.ts` |
| Barrières de paiement (acompte 50 %, solde) | Construit | `tests/payment-barrier.test.ts` |
| Frontières de code (mutations vérifiées) | Construit | `tests/boundaries.test.ts` |
| CI GitHub (typecheck, tests, build) | Écrite, **non exécutée** (pas de push possible) | |

## Phase 2 · Fondation des données : terminée et testée (base locale PGlite uniquement)

| Élément | État | Vérification |
|---|---|---|
| 7 migrations, 18 tables demandées + `admins`, `runs`, `suppression_list`, `template_versions` | Construit | `tests/db-migrations.test.ts` |
| RLS activée partout, FK indexées, statuts identiques au code TypeScript | Construit | idem |
| Transitions de statut en SQL = code TypeScript (> 10 000 combinaisons) | Construit | `tests/db-guards.test.ts` |
| Séparation des rôles (prospection sans accès paiements / production / `provision`) | Construit | idem |
| Barrières d'acompte (50 %) et de solde dans la base | Construit | idem |
| Paiements, acceptation, approbation de message : humains seulement | Construit | idem |
| Liste d'exclusion bloquant les messages sortants | Construit | idem |
| File de tâches : idempotence, réclamation, reprise après panne | Construit | `tests/db-jobs.test.ts` |
| Garde-fous vérifiés par mutation (7 mutations détectées) | Fait | |

**Aucune migration appliquée à un projet distant.** En attente de votre approbation et du projet Supabase dédié.

## Phase 3 · Prospector : fonctionnel sur données de test

| Élément | État | Vérification |
|---|---|---|
| Recherche par secteur et ville, plafonds, paramètres validés | Construit | `tests/prospector-run.test.ts` |
| Normalisation (noms, téléphones +224, sites web, pages Facebook ≠ site) | Construit | `tests/prospector-pure.test.ts` |
| Classification du secteur avec confiance (< 70 % : à vérifier) | Construit | idem |
| Dédoublonnage (identifiant, nom+ville, téléphone, domaine, lieu) ; succursales conservées | Construit | idem + run |
| Liste d'exclusion respectée avant tout enregistrement | Construit | run (mutation détectée) |
| Enregistrement atomique : prospect + faits sourcés + contact + tâche `audit` | Construit | run (mutation détectée) |
| Idempotence : relancer ne crée rien de plus | Construit | run + script réel |
| Tâche `discover` traitée par le worker, erreurs classées (nouvel essai / abandon) | Construit | run |
| Fonctionne avec les seuls privilèges du rôle `app_prospecting` | Construit | run (client à rôle) |
| Interface de lancement manuel (`/prospector`) | Construit | testée dans un navigateur (Playwright) |
| Client Google Places (en-têtes, masque de champs, pagination bornée, erreurs, clé jamais divulguée) | Construit | `tests/prospector-google.test.ts` (fetch simulé) |
| Google Places **réel** | **Non testé** : aucune clé, aucun appel | voir D-013 |

Le Prospector transmet chaque prospect à l'étape `audit`, en file jusqu'à la construction de l'agent 2.

## Phase 4 · Website Auditor : fonctionnel sur sites fictifs locaux

| Élément | État | Vérification |
|---|---|---|
| Protection SSRF (IPv4/IPv6, DNS, redirections, ports, noms internes) | Construit | `tests/auditor-ssrf.test.ts` (113 cas), mutations détectées |
| Client HTTP sécurisé (délai, taille, bombe de décompression, pas de DNS rebinding, certificat invalide) | Construit | `tests/auditor-safe-fetch.test.ts` |
| Chromium : requêtes interceptées, JavaScript désactivé, captures d'écran | Construit | `tests/auditor-engine.test.ts` (vrai Chromium, « canari » local), mutations détectées |
| Contrôles design, mobile, performance, SEO, confiance | Construit | `tests/auditor-checks.test.ts` |
| Notation déterministe, classification, priorité commerciale | Construit | `tests/auditor-scoring.test.ts` |
| Moteur d'audit : accessible, 404/500, DNS, SSL, redirections, lent, noindex, robots, JavaScript, SSRF | Construit | `tests/auditor-engine.test.ts` |
| Intégration file de tâches : 13 tâches du Prospector, idempotence, reprise, isolation, rôles SQL | Construit | `tests/auditor-run.test.ts` |
| Migration 8 (extension de `audits`) | Construite, **locale seulement** | `tests/db-migrations.test.ts` |
| Interface `/auditor` et rapport `/auditor/[id]` | Construit | testée dans un navigateur (bureau et 390 px) |
| PageSpeed Insights | Construit, **désactivé** | testé avec un faux client |
| Audit d'un site réel sur Internet | **Non fait** | aucun trafic externe pendant les tests |

## Non construit

Provisionnement réel (P3), Supabase distant, Google Places réel, agents 3 à 8, authentification du tableau de bord.
