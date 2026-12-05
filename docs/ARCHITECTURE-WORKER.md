# Architecture 24 h/24 : worker avec Chromium hébergé

Objectif : WebAI fonctionne sans dépendre d'un ordinateur personnel. L'interface (Vercel) est accessible depuis tout appareil ; les tâches qui exigent un navigateur (rendu des sites de l'Auditor, captures, validation navigateur du Builder) s'exécutent sur une infrastructure distante.

## Vue d'ensemble

```
Téléphone / tablette / PC / Mac ──► Vercel (interface Next.js, accès protégé, SSR)
                                        │  écrit les demandes                │ lit les résultats
                                        ▼                                    ▲
                              Supabase (PostgreSQL) : file unique agency.jobs, fichiers, dossiers
                                        ▲                                    │
                                        │ claim_job / complete_job / fail_job (rôle app_web → app_prospecting)
                              Worker externe (Node 22 + Chromium)
                              Prospector · Research · Auditor · Builder
```

- **Une seule file** : `agency.jobs`. Le worker réclame les mêmes tâches que les boutons de l'interface (bail, idempotence, essais bornés). Rien n'est dupliqué.
- **Reprise après erreur** : une tâche en échec passager revient en file avec un délai ; un worker tué en cours de tâche laisse un bail qui expire, et la passe suivante la remet en file (`agency.requeue_expired_jobs`). La boucle (`src/runners/worker-loop.ts`, testée) survit à une base injoignable : attente exponentielle bornée (5 min), puis reprise.
- **Validation humaine inchangée** : le worker génère, analyse, capture ; il ne peut ni publier, ni partager, ni toucher aux paiements, ni créer une tâche `provision` (rôle `app_prospecting` seulement ; `app_production` inatteignable).
- **Sécurité** : un seul rôle de connexion, `app_web`, sans droit propre ; TLS vérifié (certificat public Supabase fourni dans `docs/certs/`) ; refus de démarrer avec un rôle propriétaire ou une clé d'infrastructure ; aucun secret dans le dépôt ni dans l'image.
- **Interface responsive** : l'interface est servie par Vercel, indépendamment du worker ; elle ne dépend ni d'un poste ni d'une machine d'utilisateur.

## Où s'exécute le worker : comparatif

Prix et limites **indicatifs, à confirmer** sur les pages des fournisseurs (relevés à la date de rédaction, sources en bas de page).

| Option | Coût | Chromium | Disponibilité | Limites et risques | État |
|---|---|---|---|---|---|
| **A. GitHub Actions** (dépôt public) | gratuit | oui (exécuteur Ubuntu) | passes toutes les 10 min, au mieux (retards possibles) | planification seulement depuis la **branche par défaut** ; désactivée après 60 jours sans activité du dépôt ; secret `DATABASE_URL` dans GitHub Actions | **implémentée** (`.github/workflows/worker.yml`) |
| **B. Serveur gratuit permanent** (Oracle Cloud « Always Free », ARM 4 cœurs / 24 Go) | gratuit | oui (conteneur) | 24 h/24, passes toutes les 20 s | compte avec carte bancaire de vérification ; capacité souvent indisponible ; offre à vérifier | **prêt** (`Dockerfile.worker`, `deploy/worker/docker-compose.yml`), à créer par vous |
| **C. VPS bon marché** (Hetzner, environ 4 à 6 €/mois) | payant | oui | 24 h/24 | abonnement à valider | **prêt**, non souscrit |
| **D. Conteneur géré** (Fly.io, environ 6 $/mois pour 1 Go ; Railway, Render) | payant | oui | 24 h/24, redémarrage automatique | abonnement à valider ; 2 Go conseillés pour Chromium | **prêt**, non souscrit |
| **E. Fonctions Vercel + Chromium allégé** | gratuit | partiel | passes seulement à la demande ; Vercel Cron : production seulement, 1 passage par jour sur l'offre gratuite | 300 s par exécution ; exclut la production | non retenue |
| Poste personnel | gratuit | oui | dépend du poste | **refusé** | exclu |

### Recommandation

1. **Maintenant, gratuit : option A.** Passes planifiées avec Chromium, sans serveur à gérer.
2. **Pour un vrai 24 h/24 à latence faible : option B si Oracle est disponible, sinon C** (environ 5 €/mois) avec le même conteneur. Le choix et le budget sont à valider par vous.

## Option A : mise en service (GitHub Actions)

Fichier : `.github/workflows/worker.yml`. À chaque passe (toutes les 10 minutes) : Node 22, `npm ci`, Chromium, contrôle de la configuration, puis `npm run agent:worker -- --once --max-minutes 20`. Les passes ne se chevauchent pas (`concurrency`).

Deux réglages, à faire une fois :

1. **Secret** : Settings > Secrets and variables > Actions > New repository secret, nom `DATABASE_URL`, valeur = chaîne du pooler pour `app_web` (`postgresql://app_web.<réf>:<mot de passe>@<hôte du pooler>:6543/postgres`). Le secret est chiffré par GitHub, masqué dans les journaux, et **non transmis aux exécutions déclenchées par des forks**.
2. **Planification** : GitHub ne déclenche les passes planifiées que depuis le fichier présent sur la **branche par défaut** (`main`). Tant que `main` n'est pas modifiée, le worker ne s'exécute que lors d'un `push` touchant le worker sur `deployment/vercel-production` (une passe par modification) ou par un lancement manuel. Pour activer la planification, il faut copier **ce seul fichier** sur `main` (aucun code applicatif) : décision réservée à l'utilisateur.

Limites : retards possibles des passes planifiées ; désactivation automatique après 60 jours sans activité du dépôt (un commit suffit à la réactiver).

## Options B, C, D : serveur permanent (conteneur)

Image : `Dockerfile.worker` (Node 22, Chromium à la version exacte de `playwright-core`, utilisateur sans privilège, aucun secret dans l'image). Sur le serveur :

```
git clone --branch deployment/vercel-production https://github.com/RagWeb-design/WebAi.git
cd WebAi
printf 'DATABASE_URL=%s\n' '<chaîne du pooler pour app_web>' > deploy/worker/worker.env && chmod 600 deploy/worker/worker.env
docker compose -f deploy/worker/docker-compose.yml up -d --build
```

Le conteneur redémarre seul (`unless-stopped`), est en lecture seule, sans capacité Linux, limité à 2 Go de mémoire. Journaux : `docker compose -f deploy/worker/docker-compose.yml logs -f`.

## Vérification (quel que soit l'hébergement)

1. Dans Supabase, une session `app_web` apparaît pendant l'exécution (`pg_stat_activity`).
2. Les tâches `discover`, `research`, `audit`, `build_demo` passent de `queued` à `done` ; les captures apparaissent dans `agency.file_objects` ; les versions du Builder dans `agency.site_builds`, **complètes** (non « partielles »).
3. Un arrêt brutal du worker laisse une tâche `running` dont le bail expire ; la passe suivante la remet en file.

## Ce qui n'a pas pu être vérifié

- L'image Docker n'a pas été construite ni exécutée (pas de démon Docker dans l'environnement de développement) ; le workflow GitHub n'a pas été exécuté (son API n'est pas accessible depuis cet environnement) ; aucun serveur n'a été créé.
- Vérifié : la boucle du worker (tests unitaires, reprise après panne, arrêt propre, code de sortie), les refus de configuration (rôle propriétaire, variable d'infrastructure, base injoignable).

Sources : [GitHub Actions, planification et inactivité](https://github.com/orgs/community/discussions/185355), [tarifs Fly.io](https://fly.io/docs/pricing/), [Oracle Cloud Always Free](https://www.servethehome.com/oracle-cloud-giving-away-ampere-arm-a1-instances-always-free/).
