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

## Phase 5 · Business Research : fonctionnel sur sites fictifs locaux

| Élément | État | Vérification |
|---|---|---|
| Fiabilité CONFIRMÉ / SUPPOSÉ / INCONNU, preuves, contradictions conservées, fusion et dédoublonnage | Construit | `tests/research-reliability.test.ts` |
| Données factices refusées (lorem ipsum, numéros bidon, e-mails d'exemple) | Construit | idem |
| Extraction du site officiel (JSON-LD, balises, offres, tarifs GNF, FAQ, témoignages, liens publiés, couleurs) | Construit | `tests/research-providers.test.ts` |
| robots.txt respecté, SSRF, pages bornées, contenu actif jamais exécuté, injection traitée comme donnée | Construit | idem + `tests/research-run.test.ts` |
| Hypothèses fondées, informations inconnues, complétude `completeness-1.0.0` | Construit | `tests/research-engine.test.ts` |
| Profil en 12 sections et sortie Website Builder versionnée (v1.0.0) | Construit | idem |
| Migration 9, preuve obligatoire à la validation de la transaction, droits (production sans accès) | Construite, **locale seulement** | `tests/research-db.test.ts` |
| Intégration file de tâches : 13 tâches de l'Auditor, idempotence, reprise, transaction, erreurs réseau, tentatives bornées | Construit | `tests/research-run.test.ts` |
| D-013 : aucune donnée Google Places dans les dossiers | Construit | engine, run, boundaries |
| Interface `/research` et `/research/[id]` (filtres, tri, historique, actualisation limitée) | Construit | testée dans un navigateur (bureau et 390 px) |
| Garde-fous vérifiés par mutation (6 mutations détectées) | Fait | |
| Annuaires et registres réels | **Non branchés** | aucun service payant activé |
| Recherche sur un site réel d'Internet | **Non faite** | aucun trafic externe pendant les tests |
| Website Builder | **Non construit** | la tâche `build_demo` attend, intacte |

## Phase 6 · Website Builder : fonctionnel sur dossiers fictifs, démonstrations locales

| Élément | État | Vérification |
|---|---|---|
| Configuration de site versionnée, validée, avec provenance de chaque texte | Construit | `tests/builder-site.test.ts` |
| 9 modèles (restaurant, hôtel, cabinet, boutique, produits, services, beauté, entreprise, vitrine) : structure, mise en page et microtexte propres | Construit | idem (cinq entreprises fictives) |
| Thème : couleurs de marque observées, contrastes AA calculés, positionnement (hypothèse) modulant le style | Construit | idem |
| Rendu en vrai site statique (HTML/CSS/JS), échappement strict, URL reconstruites, aucune ressource tierce | Construit | idem + `tests/builder-boundaries.test.ts` |
| Aucun contenu inventé : ancrage + contrôle de véracité ; contradictions non publiées | Construit | idem (mutations détectées) |
| Dossier incomplet, informations inconnues, images manquantes, données hostiles | Construit | idem |
| Validation statique (SEO, accessibilité, liens, formulaires, images, poids, sécurité, véracité) | Construit | idem |
| Validation dans Chromium : 390 / 768 / 1280 px, menu, navigation, clavier, formulaire, console, performance, captures | Construit | `tests/builder-browser.test.ts` (vrai Chromium, défauts détectés) |
| Agent `build_demo` : idempotence, reprise, nouvelles tentatives bornées, dossier pauvre → humain | Construit | `tests/builder-run.test.ts` |
| Migration 10 : versions immuables, avis humain, garde « prête », production sans accès | Construite, **locale seulement** | `tests/builder-db.test.ts` |
| Interface `/builder` et `/builder/[id]` : liste, aperçu isolé 3 formats, captures, rapport, historique, relance, validation humaine | Construit | testée dans un navigateur |
| Garde-fous vérifiés par mutation (6 mutations détectées) | Fait | |
| Hébergement, URL publique, domaine, publication, partage externe | **Non construits (interdits à ce stade)** | décision D-033 |
| Générer avec des images du client (téléversement dans l'interface) | **Non construit** | le moteur les accepte, aucun écran ne les fournit |
| Site généré à partir d'un dossier réel d'Internet | **Non fait** | aucun trafic externe pendant les tests |

## Mode « sortie par proxy » de l'Auditor : implémenté, verrouillé

| Élément | État | Vérification |
|---|---|---|
| Transport CONNECT + TLS vérifié, liste d'hôtes exacts, proxy en boucle locale, aucune authentification | Construit, **inactif par défaut** | `tests/egress-proxy.test.ts` (65 cas) |
| Refus avant contact avec le proxy (hôte hors liste, IP, noms internes, identifiants, ports, HTTP, redirections) | Construit | idem |
| Proxy hostile (403/407/429/502/504/illisible/muet), TLS hostile, limites de ressources, plafond de connexions | Construit | idem |
| Audit, recherche et Chromium en mode proxy ; refus classé « analyse impossible depuis cet environnement » | Construit | `tests/egress-integration.test.ts` |
| Mode normal inchangé (DNS local, validation, épinglage) | Vérifié | suites existantes + mutations |
| Verrou d'activation (`egress-check`) | Construit | `tests/egress-gate.test.ts` |
| Protection contre les noms résolus vers une adresse privée | **Non démontrable** : mode NON activable | docs/EGRESS-PROXY.md |

## Mode instantané local (test d'une entreprise réelle sans connexion) : construit, en attente des fichiers

| Élément | État | Vérification |
|---|---|---|
| Import de fichiers capturés par le navigateur (SHA-256, domaine exact, 8 pages, tout ou rien, conservation des octets bruts et des versions remplacées) | Construit | `tests/snapshot-import.test.ts` |
| Client sans réseau, « non importé » = inconnu, aucun résultat DNS/TLS/délai fabriqué, provenance par fichier et SHA-256 | Construit | `tests/snapshot-agents.test.ts` |
| Garde-fou réseau (échec fermé) et preuve d'absence de réseau avant exécution (espace réseau vide) | Construit | `tests/snapshot-network.test.ts`, répétition sur site fictif |
| Pipeline Prospector → Auditor → Research → Builder sur contenu importé, 0 tentative réseau | Vérifié sur un site **fictif** | `tests/snapshot-network.test.ts` + `npm run rfc-snapshot:isolated` |
| Aucun verrou modifié (empreintes de `ssrf.ts` et `egress-proxy.ts`), mode proxy non réactivé | Vérifié | `tests/snapshot-boundaries.test.ts` |
| Fichiers réels de RFC | **Non fournis** : le pipeline n'a pas été exécuté sur RFC | docs/SNAPSHOT.md |

## Phase 7 · Demo Publisher : export ZIP local construit, hébergement préparé et désactivé

| Élément | État | Vérification |
|---|---|---|
| Validation humaine et autorisation de partage : deux actes distincts, expirants, révocables ; refus sans l'un ou l'autre | Construit | `tests/publisher-agent.test.ts` (règles + déclencheurs SQL) |
| Refus si Builder non terminé, version non validée, partage non autorisé, erreurs bloquantes, version partageable absente, version obsolète, démonstration expirée, prospect arrêté | Construit | idem |
| Export ZIP : pages, CSS, JS, ressources, README, métadonnées, sommes de contrôle ; déterministe ; version partageable seulement | Construit | `tests/publisher-package.test.ts` |
| ZIP sans dépendance : Zip Slip, liens, doublons, bombes, CRC ; extraction sûre ; interopérable (Python, unzip) | Construit | `tests/publisher-zip.test.ts` (38 cas) |
| Aucun secret, fichier d'environnement, base de données ni version interne dans un export | Construit | `tests/publisher-package.test.ts` |
| Le site fonctionne après extraction (file:// et serveur local, mobile et ordinateur, formulaire sans réseau) | Vérifié dans Chromium | `tests/publisher-extract.test.ts` |
| Téléchargement revérifié à chaque fois ; expiration ; désactivation ; historique en ajout seul | Construit | `tests/publisher-download.test.ts` |
| Aucune infrastructure, aucun paiement, aucun réseau pendant le cycle complet | Vérifié | `tests/publisher-boundaries.test.ts`, garde-fou réseau |
| Interface `/publisher`, `/publisher/[id]`, téléchargement | Construit, parcourue dans un navigateur | copie isolée du projet, base fictive |
| Hébergement distant (interface prête, aucun fournisseur, désactivé) | **Non construit volontairement** | décision D-040 |
| Migration 11 | Locale seulement | jamais appliquée à distance |

## Phase 8 · Outreach : préparation et validation humaine construites, aucun envoi

| Élément | État | Vérification |
|---|---|---|
| Messages personnalisés par canal (WhatsApp, e-mail, SMS, message personnalisé), plusieurs variantes, ancrage de chaque affirmation | Construit | `tests/outreach-generator.test.ts` |
| Règles de validation : contact antérieur, usurpation, garanties, pression, nombres/liens inventés, hypothèses et contradictions, désinscription | Construit | idem (balayage exhaustif des messages générés) |
| Validation humaine obligatoire, liée à l'empreinte du texte ; historiques en ajout seul | Construit | `tests/outreach-db.test.ts` (migration 12) |
| Liste de suppression, refus, opposition, converti : appliqués par la base | Construit | idem + `tests/outreach-agent.test.ts` |
| Relances : délais configurables, validation humaine, jamais après refus/réponse/opposition ; idempotence et reprise | Construit | `tests/outreach-agent.test.ts` |
| Aucun envoi, aucun compte, aucun réseau, aucun paiement | Vérifié | `tests/outreach-boundaries.test.ts`, garde-fou réseau |
| Interface `/outreach`, `/outreach/[id]` | Construite, parcourue dans un navigateur | copie isolée du projet, base fictive |
| Modèle de langage | **Non branché** (aucune clé, aucun service payant) | `prompts.ts` prépare un rédacteur futur |
| Migration 12 | Locale seulement | jamais appliquée à distance |

## Phase 9 · Sales Manager : gestion commerciale construite, aucun paiement réel

| Élément | État | Vérification |
|---|---|---|
| Pipeline de 16 statuts, transitions identiques en SQL et en TypeScript (512 combinaisons), conditions d'entrée vérifiées par la base | Construit | `tests/sales-rules.test.ts`, `tests/sales-db.test.ts` (migration 13) |
| Qualification confirmé / déduit / inconnu (l'agent n'écrit jamais « confirmé ») | Construit | `tests/sales-db.test.ts`, `tests/sales-agent.test.ts` |
| Catalogue et tarifs configurables (GNF, USD, EUR, sans taux de change), remises autorisées, prix jamais inventés | Construit | `tests/sales-rules.test.ts`, `tests/sales-db.test.ts` |
| Devis numérotés et versionnés, validation humaine, contenu figé par empreinte, PDF et impression | Construit | `tests/sales-db.test.ts`, `tests/sales-rules.test.ts` |
| Acompte ≥ 50 % confirmé par un humain, solde, historique des paiements, preuve ≠ confirmation | Construit | `tests/sales-payments.test.ts` |
| Barrières : pas de `provision` sans acompte confirmé, pas de livraison sans solde confirmé | Construit (fonctions de la migration 6 étendues) | `tests/sales-payments.test.ts` |
| Dossier de transfert `onboarding-handoff/1.0` (aucune infrastructure créée) | Construit | `tests/sales-payments.test.ts`, `tests/sales-agent.test.ts` |
| Idempotence, reprise après panne, historique en ajout seul | Vérifié | `tests/sales-agent.test.ts`, `tests/sales-payments.test.ts` |
| Aucun réseau, aucun fournisseur de paiement, aucune écriture hors tables commerciales | Vérifié | `tests/sales-boundaries.test.ts` |
| Interface `/sales`, `/sales/[id]`, `/sales/pricing`, devis imprimable et PDF | Construite, parcourue dans un navigateur (ordinateur et téléphone) | copie isolée, base fictive, `npm run demo:sales` |
| Migration 13 | Locale seulement | jamais appliquée à distance |

Limites : voir `docs/SALES-MANAGER.md` (pas d'authentification du tableau de bord, pas de remboursement, pas de signature électronique, recette sur Postgres réel à faire).

## Phase 10 · Client Onboarding & Deployment : gestion du projet client construite, aucune infrastructure réelle

| Élément | État | Vérification |
|---|---|---|
| Conditions d'entrée (devis accepté, accord, acompte ≥ 50 % confirmé par un humain, dossier complet, devis inchangé) en SQL et TypeScript, revérifiées à chaque étape | Construit | `tests/onboarding-rules.test.ts`, `tests/onboarding-db.test.ts` (migration 14) |
| Projet client isolé (17 tables `onb_*`, RLS, historique en ajout seul), cycle de vie à 10 statuts contrôlé par la base | Construit | `tests/onboarding-db.test.ts`, `tests/onboarding-flow.test.ts` |
| Collecte (4 statuts, rien d'inventé), documents sécurisés, cahier versionné lié à l'empreinte du devis, validation humaine avant développement | Construit | `tests/onboarding-db.test.ts`, `tests/onboarding-rules.test.ts` |
| Périmètre : hors périmètre détecté et transmis au Sales Manager, jamais « inclus » par l'agent | Construit | `tests/onboarding-agent.test.ts`, `tests/onboarding-rules.test.ts` |
| Plan, tâches, dépendances, blocages, jalons ; réalisation terminée avant les tests | Construit | `tests/onboarding-db.test.ts` |
| Validations du client explicites, sourcées ; le silence n'est jamais une validation | Construit | `tests/onboarding-db.test.ts` |
| Contrats d'infrastructure (comptes du client, aucun secret, passerelle désactivée) | Construit (contrats seulement) | `tests/onboarding-rules.test.ts`, `tests/onboarding-boundaries.test.ts` |
| Tests avant livraison, livraison, procès-verbal ; livraison refusée sans solde confirmé | Construit | `tests/onboarding-flow.test.ts`, `tests/onboarding-db.test.ts` |
| Idempotence, reprise sur incident, aucun appel externe, `provision` jamais réclamée | Vérifié | `tests/onboarding-agent.test.ts` |
| Frontières du code source et de la migration | Vérifié | `tests/onboarding-boundaries.test.ts` |
| Interface `/onboarding`, `/onboarding/[id]`, téléchargement d'un document | Construite, parcourue dans un navigateur (ordinateur et téléphone) | copie isolée, base fictive, `npm run demo:onboarding` |
| Migration 14 | Locale seulement | jamais appliquée à distance |

Limites et intégrations à activer : voir `docs/CLIENT-ONBOARDING.md` (comptes, domaine, déploiement, vérifications réelles non activés ; tests consignés et non exécutés ; avenants par nouveau dossier de transfert).

## Phase 11 · Agency Command Center : supervision et coordination construites, aucune exécution externe

| Élément | État | Vérification |
|---|---|---|
| Orchestrateur (verrou, reprise, observation, chaînes du contrat, dépôt priorisé) sur la file unique `agency.jobs` ; n'est pas un agent | Construit | `tests/command-orchestrator.test.ts`, `tests/command-boundaries.test.ts` |
| Journal des tentatives (durées, résultats), suspension, annulation, relance bornée (3), `provision` jamais planifiable | Construit | `tests/command-db.test.ts`, `tests/command-orchestrator.test.ts` |
| Incidents (gravité, filtres, assignation, commentaires, résolution, réouverture), jamais masqués par un succès | Construit | `tests/command-orchestrator.test.ts` |
| Validations humaines dérivées des modules, liées à la version exacte, exécutées dans le module d'origine, sans envoi | Construit | `tests/command-approvals.test.ts` |
| Six rôles, 21 droits (SQL = TypeScript), refus côté serveur, tentative consignée | Construit | `tests/command-db.test.ts`, `tests/command-rules.test.ts`, navigateur (observateur) |
| Analyses par période, sans double comptage, finances = paiements confirmés par devise, export CSV neutralisé | Construit | `tests/command-analytics.test.ts` |
| Interface `/command-center` (tableau de bord, agents, flux, validations, incidents, tâches, projets, analyses, équipe, notifications, recherche) | Construite, parcourue dans Chromium à 1280 et 390 px | `tests/command-browser.test.ts` (base fictive isolée) |
| Frontières du code source et de la migration | Vérifié | `tests/command-boundaries.test.ts` |
| Migration 15 | Locale seulement | jamais appliquée à distance |

Limites : pas d'authentification (identité déclarée) ; la priorité ordonne le dépôt, pas la réclamation (FIFO) ; une tâche en cours n'est pas interruptible ; une passe de l'orchestrateur se lance à la main.
Détails : `docs/AGENCY-COMMAND-CENTER.md`.

## Déploiement Vercel (branche `deployment/vercel-production`) : préparé, recetté en local sur PostgreSQL 16 réel, non déployé

| Élément | État | Vérification |
|---|---|---|
| Adaptateur `pg` : un rôle de connexion minimal, `SET LOCAL ROLE` par transaction, compatible pooler | Construit | `tests/pg-real.test.ts` (12 tests ; 10 exigent `RECETTE_PG_URL`) |
| Protection d'accès temporaire (proxy Basic + jeton interne revérifié), fermée par défaut | Construite | `tests/access-gate.test.ts`, 401/503 constatés sur build de production |
| Fichiers générés en base (migration 16, `agency.file_objects`) | Construit | `tests/pg-real.test.ts`, aperçu, captures et ZIP servis depuis PostgreSQL |
| Garde-fou des migrations distantes (identité, confirmation, base neuve) | Construit | `tests/access-gate.test.ts` |
| Migrations 1 → 16 sur PostgreSQL 16 réel, rôles non superutilisateur | Vérifié (base locale jetable) | `scripts/db-remote.ts migrate` |
| Parcours sur build de production + PostgreSQL réel (Chromium local) : 21 pages, prospection, audit, recherche, démonstration + captures, validation humaine, autorisation de partage, export ZIP, téléchargement, ventes/outreach/onboarding (balayages), demande + passe de l'orchestrateur, worker externe | Vérifié en local | recette de la session, journal serveur sans erreur |
| Chromium dans les fonctions Vercel | **Indisponible** | Builder non validable sur Vercel seul : worker externe (D-076) |
| Supabase distant, projet Vercel, URL Preview | **Non faits** | en attente de l'identité du projet Supabase et de l'accès à l'équipe Vercel |

Non vérifié sur PostgreSQL réel par l'interface : devis → PDF, documents de vente/onboarding (couverts par les tests PGlite, pas par un parcours réel), démonstrations `npm run demo:*` (elles utilisent des astuces réservées au superutilisateur).
Détails et marche à suivre : `docs/DEPLOYMENT-VERCEL.md`.

## Non construit

Provisionnement réel (P3, tâche `provision`), création réelle de comptes Vercel / Supabase, achat de domaine, déploiement, Supabase distant, Google Places réel, authentification du tableau de bord (les rôles du centre de contrôle la préparent mais ne la remplacent pas), planification automatique des passes de l'orchestrateur.
