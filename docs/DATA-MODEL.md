# Modèle de données

Huit migrations dans `supabase/migrations/`, toutes dans le schéma `agency` (hors API Data de Supabase).
**Aucune n'a été appliquée à un projet distant** : elles ne tournent que sur PGlite (tests locaux).

## Tables

| Migration | Tables |
|---|---|
| 1 | `admins` (humains autorisés), fonctions `is_admin()`, `touch_updated_at()`, rôles `app_prospecting`, `app_production`, `app_admin` |
| 2 | `campaigns`, `runs`, `businesses`, `contacts`, `suppression_list`, `facts`, `audits`, `scores` |
| 3 | `templates`, `template_versions`, `site_configs`, `deployments`, `messages`, `tasks` |
| 4 | `deals`, `payments`, `clients`, `production_packages`, `production_projects` |
| 5 | `jobs`, `events`, fonctions `enqueue_job`, `claim_job`, `complete_job`, `fail_job`, `requeue_expired_jobs` |
| 6 | Déclencheurs de garde (statuts, paiements, accords, messages, barrières de production) |
| 7 | Privilèges et politiques RLS |
| 8 | Extension de `audits` pour le Website Auditor (classification, priorité, note globale, scores par catégorie, captures, `job_id` unique) |
| 9 | Business Research : `research_dossiers`, `research_sources`, `research_facts`, `research_evidence` (preuve obligatoire pour un fait confirmé, `google_places` exclu, aucun accès pour la production) |
| 10 | Website Builder : `site_builds` (historique immuable des versions, rapport de validation, avis humain), modèles publiés, gardes « humain seulement » |

Reportées volontairement (zone production, pas encore nécessaires) : `access_grants`, `domain_orders`,
`provisioned_resources`, `handover_packages`.

## Invariants portés par la base

- Un prospect naît à `detected` ; les transitions suivent exactement `src/core/status.ts` (test sur plus de
  10 000 combinaisons).
- Un humain = connexion `app_admin` ET utilisateur déclaré dans `agency.admins` annoncé via
  `app.admin_user_id`. Aucun autre rôle ne peut s'en réclamer.
- Acceptation, confirmation de paiement, approbation et envoi d'un message : humains uniquement.
- Un paiement confirmé est immuable ; `(provider, provider_ref)` est unique.
- Acompte ≥ 50 % : requis pour tout projet de production, tout déploiement de production, tout statut
  d'infrastructure et toute tâche `provision`. Solde : requis pour la mise en ligne et la livraison.
- Un site vitrine (`static`) n'a jamais de projet Supabase.
- Toute démonstration expire ; une seule démonstration active par prospect.
- Aucun fait public sans URL de source.
- Aucun message sortant vers un prospect de la liste d'exclusion (téléphone, email, lieu, domaine).
- Journal `events` en ajout seul, sans clé étrangère, sans donnée personnelle.

## Matrice des privilèges

| Table | app_prospecting | app_production | app_admin (humain) |
|---|---|---|---|
| businesses | lire, créer, modifier | lire, modifier le statut | tout |
| deals, payments | **lire seulement** | lire | tout |
| production_projects | **aucun accès** | lire, créer, modifier | tout |
| site_configs, deployments | démonstrations seulement | lire ; déploiements de production | tout |
| messages | brouillons sortants seulement | — | tout |
| jobs | tout sauf `provision` | `provision` seulement | tout |
| events | lire, ajouter | lire, ajouter | lire, ajouter |

Les rôles `anon`, `authenticated` et `service_role` n'ont aucun accès. Les rôles applicatifs sont créés
`NOLOGIN` : le `LOGIN` et le mot de passe sont ajoutés hors migration (voir `docs/SETUP.md`).

## Tests

`tests/db-migrations.test.ts`, `tests/db-guards.test.ts`, `tests/db-jobs.test.ts`. Les garde-fous
critiques ont été vérifiés par mutation : supprimer la protection fait échouer un test.
