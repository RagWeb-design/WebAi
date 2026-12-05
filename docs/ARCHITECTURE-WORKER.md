# Architecture gratuite 24 h/24

Contraintes posées : **entièrement gratuit**, **aucune coordonnée bancaire**, **aucun abonnement**, **aucune dépendance à un ordinateur ou à un téléphone**, accès depuis tous les appareils, rien sur `main` ni en Production.

## 1. Solutions gratuites étudiées

| Solution | Verdict | Raison (et niveau de vérification) |
|---|---|---|
| **Supabase `pg_cron` + `pg_net` → route Vercel** | **retenue** | Aucun serveur, aucun nouveau compte, aucune carte. Extensions disponibles sur notre projet (`pg_cron` 1.6.4, `pg_net` 0.20.4, Vault installé : vérifié). Modèle documenté par Supabase (planificateur SQL qui appelle une URL). |
| GitHub Actions planifié | écartée | La planification exige le fichier sur `main` (interdit) et un secret `DATABASE_URL` dans GitHub (refusé). |
| Oracle Cloud Always Free | exclue | Inscription avec carte bancaire de vérification (vous l'excluez ; point à confirmer chez Oracle), reprise des instances inactives (CPU sous 20 % sur 7 jours), quotas A1 réduits de moitié selon la presse, capacité aléatoire. |
| Hugging Face Spaces (Docker gratuit) | exclue | Les Spaces ne sortent que sur les ports 80, 443 et 8080 ([documentation](https://huggingface.co/docs/hub/en/spaces-overview)) : le pooler PostgreSQL de Supabase (6543) est **inaccessible**. |
| Google Cloud, AWS, Azure (niveaux gratuits) | exclues | Carte bancaire exigée ; machine gratuite trop petite pour Chromium (connaissance générale, non revérifié ce jour). |
| Fly.io, Railway, Render (offres gratuites) | exclues | Payant ou crédit d'essai avec carte, ou 512 Mo de mémoire et mise en veille (connaissance générale, non revérifié ce jour). |
| GitHub Codespaces | exclue | Heures mensuelles limitées : pas du 24 h/24. |
| VPS (Hetzner…) | hors périmètre | Payant. Les fichiers `deploy/worker/` restent disponibles si un hébergeur gratuit sans carte apparaît un jour. |

## 2. Architecture retenue

```
Appareils (Android, iPhone, Windows, Mac, tablettes) ── HTTPS, accès protégé ──► Vercel : interface Next.js (SSR, responsive)

Supabase PostgreSQL ── pg_cron (toutes les 5 min) ── pg_net : POST ──► Vercel : /api/worker/tick (même application, même garde d'accès)
        ▲                                                                       │ traite la file agency.jobs pendant ≤ 240 s
        └──────── claim_job / complete_job / fail_job (rôle app_web → app_prospecting) ◄┘
```

- **Tout est dans les comptes existants** : Supabase (planificateur et base) et Vercel (calcul). Rien ne tourne sur votre appareil.
- **Une seule file** (`agency.jobs`), mêmes agents, mêmes règles que les boutons de l'interface et que le worker Docker. Prospector, Research, Auditor, Builder, Publisher, Outreach, Sales et la préparation de dossier client sont traités ; `provision` reste inatteignable.
- **Route `/api/worker/tick`** (POST) : remet en file les tâches à bail expiré, traite des tâches tant qu'il reste au moins 75 s sur 240 s, puis rend la main ; elle ne renvoie que des compteurs. Elle s'authentifie par **signature HMAC-SHA256 horodatée** avec un secret technique dédié (`WORKER_TICK_SECRET`), jamais avec le mot de passe d'accès : le proxy refuse tout autre appel (Basic compris), accepte uniquement POST sur ce chemin, impose une fenêtre de ±120 s et refuse une signature déjà vue ; la route recontrôle la signature elle-même. Une signature ne vaut pour aucune autre route. Si le secret est absent ou trop court, la route est fermée. Tout est testé.
- **Reprise automatique** : une tâche interrompue garde un bail qui expire, puis revient en file à la passe suivante ; les erreurs passagères sont réessayées (essais bornés) ; le planificateur ne s'arrête jamais sur une erreur.
- **Planification** : `deploy/supabase/schedule-worker-tick.sql` (toutes les 5 minutes ; le secret technique et, si besoin, le secret de contournement Vercel sont rangés dans Vault, jamais dans le dépôt). La signature calculée par PostgreSQL (`pgcrypto`) a été comparée à celle de l'application : identique.
- **Validation humaine inchangée** : rien n'est publié, partagé ni envoyé sans validation d'un humain.
- **Interface responsive** : vérifiée à 360, 375, 768 et 1280 px sur 10 pages (sans débordement), indépendante du traitement.

## 3. Limites et conditions

| Sujet | Limite |
|---|---|
| Délai de traitement | une tâche attend jusqu'à 5 minutes avant sa passe (la cadence se règle) |
| Durée d'une passe | 300 s maximum par fonction Vercel (budget 240 s) ; une tâche plus longue est reprise à la passe suivante |
| Vercel Hobby | usage **non commercial** selon [les conditions de Vercel](https://vercel.com/docs/plans/hobby) ; journaux d'exécution conservés 1 heure ; quotas d'utilisation gratuits (une dépassée met la fonction en pause 30 jours) ; 288 passes par jour à 5 min d'intervalle |
| Supabase gratuit | 500 Mo de base : les fichiers générés (captures, sites) s'y accumulent ; un projet inactif est mis en pause (les passes régulières comptent comme activité) |
| Chromium | **non disponible sur Vercel tel quel** (voir §4) : sans lui, l'Auditor n'effectue pas de rendu et le Builder enregistre ses versions en « partielles » à la 3e tentative |
| Vérification de la planification | `pg_cron` n'alerte pas ; l'état se lit dans `cron.job_run_details` et dans la file |

**Conformité Vercel Hobby : NON confirmée.** La documentation de Vercel limite l'offre Hobby à un usage **personnel et non commercial** (relevé dans les résultats de recherche ; la page elle-même n'a pas pu être lue depuis l'environnement). Une agence qui travaille pour des clients relève très probablement d'un usage commercial : cette architecture ne doit donc **pas** être présentée comme durablement conforme. Pour l'exploiter commercialement, il faut soit une confirmation écrite de Vercel, soit une offre adaptée (payante), soit un autre hébergement. De plus, les tâches planifiées natives de Vercel ne tournent qu'en production : le planificateur Supabase est indispensable à cette conception.

## 4. Chromium dans la fonction Vercel

Installé : `@sparticuz/chromium` **153.0.0** (version épinglée, alignée sur le Chromium 153 attendu par Playwright 1.63 ; licence MIT ; ajoute une vingtaine de dépendances indirectes à surveiller). Lanceur commun `src/runners/chromium.ts` (`CHROMIUM_PROVIDER=sparticuz`), chargé à la demande. Configuration du traçage Next.js : le binaire compressé et `browsers.json` de Playwright sont inclus dans les routes concernées.
- **Vérifié** : le build réussit sur Vercel ; la taille tracée des routes (175 Mo décompressés) est sous la limite d'environ 250 Mo ; le lanceur est testé.
- **Non vérifié** : l'exécution réelle de Chromium sur Vercel (démarrage, mémoire, captures). Elle se constate en lançant l'Auditor et le Builder sur le Preview ; sans quoi le Builder retombe en version « partielle ».
- Risques connus : bibliothèques système sur Node 22, mémoire de la fonction, durée du démarrage à froid.

## 5. Mise en service (après autorisations)

1. Dans Vercel : créer le secret de contournement pour automatisation si la protection Vercel Authentication reste active (gratuit).
2. Dans Supabase (SQL Editor) : activer `pg_cron` et `pg_net`, créer les deux secrets Vault, exécuter la planification de `deploy/supabase/schedule-worker-tick.sql`.
3. Vérifier : `cron.job_run_details` (succès), `net._http_response` (HTTP 200), tâches `queued` → `done`, session `app_web` dans `pg_stat_activity`.
4. Arrêt à tout moment : `select cron.unschedule('webai-worker-tick');`.

## 6. Ce qui n'a pas été vérifié

- La route `/api/worker/tick` compile et ses règles sont testées (budget de temps, reprise, compteurs seulement, garde d'accès), mais **elle n'a pas été appelée sur Vercel** : l'environnement de développement n'a pas les identifiants d'accès.
- Aucune extension n'est activée, aucune planification créée, aucun secret enregistré.
- Les points marqués « connaissance générale » du tableau §1 n'ont pas été revérifiés ce jour.
