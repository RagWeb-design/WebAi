# Architecture 24 h/24 : worker hébergé avec Chromium

Objectif : WebAI fonctionne sans dépendre d'un ordinateur ou d'un téléphone. L'interface (Vercel) est accessible depuis tout appareil ; les traitements, dont ceux qui exigent un navigateur, tournent sur un serveur distant permanent. **Aucun service n'est souscrit à ce jour** ; ce document prépare la décision.

## 1. Architecture

```
Appareils (Android, iPhone, Windows, Mac, tablettes)
        │ HTTPS, accès protégé
        ▼
Vercel : interface Next.js (SSR, responsive)  ── écrit les demandes, lit les résultats ──┐
                                                                                          ▼
                                                              Supabase PostgreSQL (eu-central-1) : file unique agency.jobs
                                                                                          ▲  claim_job / complete_job / fail_job
                                                                                          │  rôle app_web → app_prospecting, TLS vérifié
Serveur permanent (conteneur Docker, Chromium) ───────────────────────────────────────────┘
   boucle : reprise des baux expirés → traitement → pause 20 s   ·   sonde /healthz   ·   chien de garde   ·   redémarrage automatique
```

- **Une seule file** (`agency.jobs`) : le worker réclame les mêmes tâches que les boutons de l'interface (bail, idempotence, essais bornés). Rien n'est dupliqué.
- **Modules couverts** par le worker : Prospector (`discover`), Research (`research`), Auditor (`audit`, avec rendu Chromium et captures), Builder (`build_demo`, avec validation navigateur), Publisher (`publish_demo`, `purge_demo`), Outreach (`draft_outreach`), Sales (`follow_up`), préparation de dossier client (`prepare_package`). `provision` reste hors de portée (zone production, rôle `app_production` inatteignable).
- **Validation humaine inchangée** : le worker génère, analyse, capture ; il ne publie rien, ne partage rien, ne touche ni aux paiements ni aux envois.
- **Interface responsive** : servie par Vercel, indépendante du worker ; 10 pages vérifiées sans débordement à 360, 375, 768 et 1280 px.

## 2. Supervision et reprise automatique (sans migration)

| Mécanisme | Rôle | Où |
|---|---|---|
| Boucle résiliente | une panne de base ou de réseau n'arrête pas le worker : attente 40 s, 80 s… plafonnée à 5 min, puis reprise | `src/runners/worker-loop.ts` (testée) |
| Reprise des tâches interrompues | à chaque passe, les tâches dont le bail a expiré (worker tué en route) sont remises en file ou échouées selon leurs essais | `agency.requeue_expired_jobs` |
| Chien de garde | aucun signe d'activité pendant 15 min (Chromium ou base figés) : le processus s'arrête (code 3) | `src/runners/worker-health.ts` (testé) |
| Redémarrage automatique | Docker relance le conteneur après arrêt, panne, ou redémarrage du serveur ; unité systemd au démarrage | `restart: unless-stopped`, `webai-worker.service` |
| Sonde de santé | `/healthz` interne : 200 actif, 503 figé ou base injoignable ; sondée par Docker, jamais publiée | `HEALTHCHECK` |
| Signal de vie externe (facultatif) | `HEARTBEAT_URL` (HTTPS) appelée après chaque passe réussie : un service de surveillance gratuit peut vous prévenir s'il cesse | `worker-health.ts` |
| État de la file | tâches par étape, plus ancienne en attente, baux expirés, dernière tâche terminée ; code de sortie non nul si la file n'avance pas | `scripts/worker-status.ts` |
| Incidents applicatifs | échecs, tâches bloquées, délais dépassés restent visibles dans le Centre de contrôle (supervision existante) | `/command-center/monitoring` |

Limite assumée : sans migration, aucune table de « battements » n'est ajoutée ; la vie du worker se lit par la sonde, le signal de vie externe et l'état de la file.

## 3. Sécurité

- Un seul rôle de connexion, `app_web`, sans droit propre, qui n'endosse que `app_prospecting` (et `app_admin`, inutilisé par le worker) ; jamais `app_production` ni `postgres`.
- Refus au démarrage : rôle propriétaire, variable d'infrastructure (jetons Vercel, clé de service Supabase, clés de paiement).
- TLS vérifié avec le certificat public Supabase (`docs/certs/`).
- Conteneur : utilisateur sans privilège, système de fichiers en lecture seule, aucune capacité Linux, `no-new-privileges`, limites de mémoire et de processus, **aucun port publié**.
- Serveur : pare-feu `ufw` (seul SSH entrant), mises à jour de sécurité automatiques, fichier d'échange.
- Secret : saisi sans écho sur le serveur (`worker.env`, droits 600), jamais dans git, jamais dans l'image, jamais dans une conversation. Compte d'hébergeur : authentification à deux facteurs recommandée.

## 4. Compatibilité ARM64 / x86_64

| Élément | x86_64 | ARM64 | Vérifié |
|---|---|---|---|
| Code du worker (TypeScript, `pg`, aucun module natif) | oui | oui | indépendant de l'architecture |
| Image `node:22-bookworm-slim` | oui | oui | image officielle multi-architecture (non vérifiée ici : pas de démon Docker) |
| Chromium de `playwright-core` 1.63.0 | oui | oui | le registre de Playwright fournit des builds Linux **x64 et arm64** pour Ubuntu 22.04 / 24.04 et Debian 12 |
| Exécution réelle de Chromium | **oui** (les tests navigateur du dépôt passent sur cette machine x86_64) | **non testé** | aucune machine ARM disponible |
| Scripts d'installation | oui | oui | refus de toute autre architecture ; `dpkg --print-architecture` pour le dépôt Docker |

Conclusion : x86_64 est le chemin le mieux éprouvé ; ARM64 est pris en charge par Playwright et Node mais **n'a pas été exécuté** : à valider par un premier démarrage (`docker compose ps` doit afficher `healthy`, et une tâche `audit` doit produire des captures).

## 5. Oracle Cloud Always Free : étude

**Ce que l'offre permet** (sources officielles et presse spécialisée, voir bas de page) : une instance Ampere A1 (ARM) `VM.Standard.A1.Flex` ; des reports indiquent qu'Oracle a **réduit** les quotas gratuits A1 de moitié (1 500 heures-OCPU et 9 000 Go-heures par mois, soit environ 2 OCPU / 12 Go en continu), au lieu des 4 OCPU / 24 Go historiques ; les petites machines AMD gratuites (1 Go) sont **trop petites pour Chromium**.

**Dimensionnement retenu** : 2 OCPU / 12 Go (marge pour Chromium, Node et le système), Ubuntu 24.04 ARM64, région d'origine **Allemagne centrale (Francfort)**, proche de Supabase eu-central-1. La région d'origine se choisit à l'inscription et ne change plus.

**Risques réels**
1. **Récupération des instances inactives** : Oracle peut reprendre une instance Always Free dont le CPU (95e centile) reste sous 20 % pendant 7 jours. Un worker en attente est précisément dans ce cas. Parade connue : passer le compte en « Pay As You Go » (aucun frais tant qu'on reste dans les limites gratuites, mais un moyen de paiement est lié au compte) ; cette parade est un engagement financier à valider par vous.
2. **Capacité** : la création d'instances A1 échoue souvent (« Out of host capacity ») ; l'obtention peut demander plusieurs jours de tentatives.
3. **Compte** : inscription avec carte bancaire de vérification ; des utilisateurs signalent des suspensions de comptes gratuits sans préavis (retours communautaires, non vérifiés ici). Une suspension coupe le worker, pas l'interface ni la base.
4. **Limites modifiables** : l'offre a déjà changé ; elle peut changer encore.
5. **ARM64** : chemin non testé (§4).

## 6. VPS économique (alternative)

Référence étudiée : **Hetzner Cloud**, 4 Go de mémoire, Allemagne.

| Plan | Architecture | Prix mensuel indicatif | Remarque |
|---|---|---|---|
| CX23 (2 vCPU, 4 Go, 40 Go) | x86_64 | environ 5,5 à 6 € HT, + 0,50 € pour l'IPv4 | les sources divergent selon la date de la hausse de 2026 |
| CAX11 (2 vCPU ARM, 4 Go, 40 Go) | ARM64 | environ 6 à 6,5 € | même remarque |

Trafic inclus : 20 To par mois en Europe. **Disponibilité** : des rapports signalent des périodes où les plans « cost-optimized » ne se commandent pas ; à confirmer au moment de la commande. D'autres hébergeurs équivalents existent (non étudiés en détail) ; l'installation est identique sur tout Ubuntu 22.04/24.04 ou Debian 12.

## 7. Comparatif final

| Critère | Oracle Always Free (A1) | VPS Hetzner (CX23) |
|---|---|---|
| Coût mensuel | 0 € (si limites respectées) ; 0 € avec Pay As You Go dans les limites | environ 6 à 6,5 € TTC hors TVA locale (indicatif) |
| Coût annuel | 0 € | environ 70 à 80 € |
| Engagement | carte bancaire (vérification) ; Pay As You Go pour éviter la reprise | abonnement mensuel résiliable, carte ou SEPA |
| Ressources | 2 OCPU ARM / 12 Go (après réduction signalée) | 2 vCPU x86 / 4 Go |
| Architecture | ARM64 (non testée) | x86_64 (éprouvée) |
| Disponibilité de l'offre | capacité aléatoire, attente possible | commande immédiate en principe ; disponibilité à confirmer |
| Risque d'arrêt imposé | élevé : reprise des instances inactives, suspensions rapportées | faible |
| Prévisibilité | faible (offre qui évolue) | forte (prix fixe) |
| Latence vers Supabase | Francfort : très faible | Allemagne : très faible |
| Effort de mise en service | élevé (console Oracle, réseau, quotas) | faible |
| Reprise après incident | identique (conteneur, `restart`, chien de garde) | identique |

## 8. Recommandation

1. **Pour un outil professionnel qui doit tourner sans surveillance : le VPS x86_64 (environ 6 €/mois).** Même image, même installation, risque d'interruption bien plus faible.
2. **Oracle Always Free : tentative gratuite acceptable seulement** si vous acceptez la carte de vérification, le Pay As You Go (ou le risque de reprise), et l'incertitude de capacité. Les artefacts sont identiques ; on peut commencer par Oracle et basculer sur le VPS sans changer une ligne de code.
3. Dans tous les cas, **aucune mise en service sans votre accord**, et la création du compte chez l'hébergeur vous revient (identité, paiement).

## 9. Mise en service (après votre décision)

1. Créer le serveur : Ubuntu 24.04 (ou 22.04, Debian 12), 4 Go de mémoire minimum, clé SSH ; coller `deploy/worker/cloud-init.yaml` dans « données utilisateur » pour l'installation automatique sans secret.
2. Sur le serveur, une seule fois : `sudo bash /opt/webai/deploy/worker/install.sh` (ou, après cloud-init, créer `worker.env` puis `sudo systemctl start webai-worker`). La chaîne `DATABASE_URL` est saisie sans écho.
3. Vérifier : `docker compose -f deploy/worker/docker-compose.yml ps` (healthy), `… exec worker npx tsx scripts/worker-status.ts` (file saine), et dans Supabase une session `app_web`.
4. Mises à jour : `sudo bash deploy/worker/update.sh`.

## 10. Ce qui n'a pas été vérifié

- Aucune image n'a été construite et aucun conteneur démarré (pas de démon Docker dans l'environnement de développement) ; l'installation sur un serveur réel n'a pas été exécutée.
- Aucun test sur ARM64.
- Vérifié : boucle, reprise, chien de garde, sonde et signal de vie (tests unitaires) ; refus de configuration et codes de sortie ; syntaxe des scripts ; validation de la chaîne `DATABASE_URL` (refus de `postgres`, du mauvais port).
- Les prix sont indicatifs et à confirmer sur les sites des fournisseurs.

Sources : [Always Free Resources (Oracle)](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm), [Oracle réduit l'offre A1 (Linuxiac)](https://linuxiac.com/?p=214114), [limites de l'offre gratuite (InfoQ)](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/), [Hetzner, ajustement des prix](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/), [Hetzner Cloud 2026 (Bitdoze)](https://www.bitdoze.com/hetzner-cloud-cost-optimized-plans/).
