# Worker externe (Chromium)

Les fonctions Vercel n'ont pas de navigateur. Trois traitements en ont besoin : le rendu des sites par l'Auditor (captures, critères visuels), la validation navigateur du Builder, et les démonstrations capturées. Le **worker externe** les exécute depuis une machine qui possède Chromium. Il ne remplace pas la file : il réclame les mêmes tâches (`agency.jobs`, `claim_job`, bail, idempotence) que les boutons du tableau de bord (D-076).

## Solution retenue : votre poste Windows 11 (gratuit, à la demande)

Aucun service payant, aucune infrastructure à héberger. Le worker tourne tant que vous le laissez ouvert ; sans lui, tout continue de fonctionner sur Vercel, sans rendu navigateur.

| Option | Coût | Décision |
|---|---|---|
| Poste Windows 11 de l'utilisateur | gratuit | **retenue** |
| GitHub Actions planifié | gratuit (limité) | écartée : exige un secret `DATABASE_URL` dans GitHub, contraire à la règle « aucun secret dans GitHub » |
| Serveur ou conteneur hébergé (VPS, Fly, Railway…) | payant | **non souscrit** ; à décider séparément |

## Installation (une fois)

1. Installer Node.js 22 ou plus récent et Git.
2. Cloner la branche de travail :
   ```
   git clone --branch deployment/vercel-production https://github.com/RagWeb-design/WebAi.git
   cd WebAi
   npm ci
   npx playwright-core install chromium
   ```
3. Copier `.env.worker.example` en `.env.worker` et renseigner `DATABASE_URL`. Ce fichier est ignoré par git ; ne l'envoyez nulle part.
   - Utilisateur `app_web.<référence du projet>` ; **jamais** `postgres`.
   - Hôte du pooler Supabase, port 6543 (mode Transaction).
   - Mot de passe de `app_web` : caractères spéciaux encodés en pourcentage.
4. Le certificat public de l'autorité Supabase est fourni (`docs/certs/supabase-root-2021-ca.pem`) ; la vérification TLS reste active.

## Lancement

```
.\scripts\worker-windows.ps1          # boucle, Ctrl+C pour arrêter
.\scripts\worker-windows.ps1 -Once    # une seule passe
```

Le script lit `.env.worker`, active `AUDITOR_BROWSER_ENABLED` et `BUILDER_BROWSER_ENABLED`, puis lance `npm run agent:worker`.

## Sécurité

- **Un seul rôle de connexion** : `app_web`, sans droit propre. Le worker agit sous `app_prospecting` (`SET LOCAL ROLE` par transaction) ; il ne peut ni créer une tâche `provision`, ni toucher aux paiements, ni passer sous `app_production`.
- **Refus au démarrage** (vérifié) : `DATABASE_URL` absente ; utilisateur `postgres`, `supabase_admin` ou `service_role` ; présence de `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL_ADMIN`, `DATABASE_URL_PRODUCTION`, clés Stripe.
- **Réseau** : sortant uniquement. Les sites des prospects sont contactés par le client sécurisé (protection SSRF, `robots.txt` respecté, limite de débit).
- **Validation humaine** conservée : le worker génère et capture ; rien n'est publié ni partagé sans validation d'un humain dans le Centre de contrôle.
- **Secrets** : `.env.worker` reste sur le poste, jamais dans git, jamais dans une conversation. En cas de doute, changez le mot de passe de `app_web` dans Supabase et mettez à jour Vercel et `.env.worker`.

## Vérification

1. `.\scripts\worker-windows.ps1 -Once` affiche « Worker externe démarré » puis le nombre de tâches traitées.
2. Dans Supabase, une session `app_web` apparaît pendant l'exécution (`pg_stat_activity`).
3. Les tâches `audit` et `research` passent de `queued` à `done` ; les captures sont dans `agency.file_objects`.

## Limites

- Le poste doit être allumé et connecté pour que les tâches navigateur avancent.
- Non vérifié sur Windows 11 à ce jour (le script PowerShell a été écrit mais pas exécuté) ; les refus au démarrage ont été vérifiés sous Linux.
