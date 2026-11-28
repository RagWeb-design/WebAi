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

## Non construit

Provisionnement réel (P3), Supabase distant, Google Places réel, agents 2 à 8.
