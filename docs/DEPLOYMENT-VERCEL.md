# Déploiement sur Vercel avec un Supabase dédié

Branche : `deployment/vercel-production` (issue de `claude/phase-11-agency-command-center`). Rien n'a été fusionné dans `main`, aucune Pull Request n'a été ouverte.
**État : le code est prêt et recetté en local sur PostgreSQL 16 réel. Aucun projet Vercel, aucune base Supabase distante, aucune URL de prévisualisation n'a été créé ni modifié par cette branche.**

## 1. Ce qui diffère de Vercel par rapport au poste local

| Sujet | Local | Vercel | Réponse apportée |
|---|---|---|---|
| Base de données | PGlite (fichier) | PostgreSQL du projet Supabase dédié | `getAppDb()` + adaptateur `pg` (`src/db/pg.ts`), `NODE_ENV=production` partout, Preview compris : `getDevDb` y est refusé |
| Rôles | `SET ROLE` de session | pooler en mode transaction : pas d'état de session | un rôle de connexion `app_web`, `SET LOCAL ROLE` par transaction (D-072) |
| Disque | lecture/écriture | lecture seule, éphémère | démonstrations et captures dans `agency.file_objects` (migration 16, D-075) |
| Chromium | présent | **absent des fonctions** | `AUDITOR_BROWSER_ENABLED=false`, `BUILDER_BROWSER_ENABLED=false` ; worker externe (D-076) |
| Durée | illimitée | 300 s maximum (plan Hobby avec Fluid Compute) | `maxDuration = 300` sur les pages qui traitent des tâches ; lots courts (5 prospects) |
| Accès | machine de l'utilisateur | URL joignable par Internet | proxy Basic fermé par défaut + jeton interne (D-074) ; ajouter la protection de déploiement de Vercel |
| Planificateur | aucun | aucun | les passes de l'orchestrateur restent manuelles (bouton) ; aucun cron payant |

La file `agency.jobs` reste le **seul** système de tâches : l'interface, l'orchestrateur et le worker externe appellent les mêmes fonctions SQL (`enqueue_job`, `claim_job`, `complete_job`, `fail_job`).

## 2. Variables d'environnement Vercel (Preview, puis Production)

À saisir **dans Vercel** (Settings → Environment Variables, cochez *Sensitive* pour les secrets). Jamais dans GitHub, jamais dans une conversation.

| Variable | Contenu | Secret |
|---|---|---|
| `DATABASE_URL` | chaîne du **pooler** Supabase (mode transaction, port 6543), utilisateur `app_web.<ref>` | oui |
| `DATABASE_SSL_CA` | (facultatif) certificat de l'autorité Supabase, PEM avec `\n` | non |
| `APP_ADMIN_USER_ID` | UUID affiché par `bootstrap-admin` | non |
| `APP_ACCESS_USER` | identifiant d'accès temporaire (≥ 3 caractères) | non |
| `APP_ACCESS_PASSWORD` | mot de passe d'accès temporaire (≥ 20 caractères) | oui |
| `AUDITOR_BROWSER_ENABLED` / `BUILDER_BROWSER_ENABLED` | `false` | non |

Sont **interdites** (le runner refuse de démarrer si elles existent) : `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL_ADMIN`, `DATABASE_URL_PRODUCTION`, clés Stripe, etc. L'application n'utilise ni la clé *service role* ni l'API REST de Supabase : seulement `DATABASE_URL`.

## 3. Préparer le nouveau projet Supabase (par vous, sur votre machine)

1. Vérifiez l'**identité** du projet (nom, référence de 20 caractères) dans le tableau de bord Supabase. Ce doit être le projet créé pour AI Web Agency, pas HEALTH PLATFORM.
2. Récupérez la chaîne de connexion **directe** du rôle `postgres` (pour les migrations seulement) ; ne la collez pas dans une conversation.
3. Contrôle sans écriture :
   ```bash
   MIGRATE_DATABASE_URL='postgresql://…' FORBIDDEN_PROJECT_REFS='<réf. HEALTH PLATFORM>' npx tsx scripts/db-remote.ts check --project-ref <réf>
   ```
   Le script affiche l'hôte, la base, la référence, les schémas et tables étrangers, et le nombre de migrations à appliquer. Il doit annoncer « La base paraît NEUVE ».
4. Après votre décision explicite :
   ```bash
   MIGRATE_DATABASE_URL='postgresql://…' FORBIDDEN_PROJECT_REFS='<réf. HEALTH PLATFORM>' npx tsx scripts/db-remote.ts migrate --project-ref <réf> --confirm I-CONFIRM-<réf>
   ```
   ```bash
   MIGRATE_DATABASE_URL='postgresql://…' npx tsx scripts/db-remote.ts provision-web --project-ref <réf> --confirm I-CONFIRM-<réf>
   ```
   ```bash
   MIGRATE_DATABASE_URL='postgresql://…' npx tsx scripts/db-remote.ts bootstrap-admin --project-ref <réf> --confirm I-CONFIRM-<réf>
   ```
   `provision-web` écrit le mot de passe aléatoire de `app_web` dans `.deploy-secrets/app_web.password` (ignoré par git). `bootstrap-admin` affiche l'UUID à mettre dans `APP_ADMIN_USER_ID`.
5. Construisez `DATABASE_URL` : `postgresql://app_web.<réf>:<mot de passe>@<hôte du pooler>:6543/postgres` (l'hôte exact est affiché dans *Connect* du tableau de bord).

Garde-fous du script : refus si la référence de la chaîne n'est pas celle de `--project-ref`, si elle figure dans `FORBIDDEN_PROJECT_REFS`, si `--confirm` manque, ou si la base contient des schémas ou tables étrangers. Les migrations sont transactionnelles et consignées dans `public._agency_migrations`.

## 4. Projet Vercel

- Import du dépôt GitHub `RagWeb-design/WebAi`, branche `deployment/vercel-production`.
- Framework : Next.js ; racine : `.` ; commandes d'installation et de build par défaut ; Node ≥ 22.
- Aucun domaine personnalisé. Aucune option payante. Activez la **protection de déploiement** de Vercel (Preview) en plus de l'accès Basic de l'application.
- Déploiement **Preview** d'abord. Pas de Production sans votre validation explicite.

## 5. Worker externe (fonctionnalités qui exigent Chromium)

```bash
DATABASE_URL='postgresql://app_web.<réf>:…@<pooler>:6543/postgres' AUDITOR_BROWSER_ENABLED=true BUILDER_BROWSER_ENABLED=true npm run agent:worker
```

Procédure complète, sécurisée et sans service payant : voir [WORKER-EXTERNE.md](WORKER-EXTERNE.md) (poste Windows, `scripts/worker-windows.ps1`). À lancer sur une machine avec Chromium (`npx playwright-core install chromium`). Option `--once` pour une seule passe. Le worker refuse un rôle propriétaire et toute variable d'infrastructure ; il agit sous `app_prospecting`. Sans lui, sur Vercel seul : audits sans rendu navigateur (les critères non vérifiables restent « inconnus »), démonstrations générées mais jamais déclarées validées.

## 6. Recette réalisée (locale, PostgreSQL 16 réel, build de production, `next start`)

Réalisée avec des rôles non superutilisateur imitant Supabase, des données de fixture et un Chromium local en lieu et place du worker.

- Migrations 1 → 17 : appliquées ; `app_web` sans accès direct aux tables, peut endosser `app_prospecting` et `app_admin`, ne peut pas endosser `app_production`.
- Accès : 401 sans identifiants ou avec un en-tête forgé ; 200 avec identifiants ; 21 pages en 200.
- Parcours : initialisation du Centre de contrôle ; prospection (12 prospects) ; 12 audits ; 10 recherches ; 1 démonstration générée avec 6 captures stockées en base ; aperçu et captures servis depuis PostgreSQL ; traversée de chemin refusée ; version partageable refusée (403) avant validation humaine, servie après ; autorisation de partage ; préparation de l'export ZIP (9 fichiers) et téléchargement ; réglages de tarifs ; balayages ventes, relances, onboarding ; demande de tâche puis passe de l'orchestrateur qui la dépose dans `agency.jobs` ; worker externe (3 recherches traitées).
- Journal du serveur : aucune erreur ni refus de permission.
- Tests : 68 fichiers, 1263 réussis, 10 ignorés (ils exigent `RECETTE_PG_URL` ; passés 12/12 lors de la recette).

**Non vérifié par l'interface sur PostgreSQL réel** : création d'un devis et son PDF, documents de vente et d'onboarding, parcours client complet jusqu'à la livraison (couverts par les tests PGlite seulement). Les scripts `npm run demo:*` ne fonctionnent pas sur une vraie base (ils utilisent `session_replication_role`, réservé au superutilisateur) : ce sont des outils de développement PGlite.
**Non vérifié sur Vercel** : tout, tant que la prévisualisation n'existe pas.

## 7. Limites connues

- Authentification : un secret partagé (Basic), pas de comptes. À remplacer avant tout usage public (D-069, D-074).
- Stockage : les fichiers sont en base ; le plan gratuit de Supabase limite la taille de la base (500 Mo). Les captures JPEG de 100 à 160 Ko par format s'accumulent ; surveillez la taille.
- Une action qui dépasse 300 s est interrompue par Vercel ; la tâche reprend grâce au bail (`lease_until`) et à l'idempotence.
- Le pooler transaction n'autorise pas les requêtes préparées nommées ni l'état de session : le code n'en utilise pas.
- Le dossier `.deploy-secrets/` et ses fichiers ne doivent jamais être commités.
