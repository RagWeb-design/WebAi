# Client Onboarding & Deployment (agent 8)

Du **dossier commercial validé** (Sales Manager) à la **livraison finale** d'un site client. L'agent **prépare** ; un **humain décide** de tout ce qui engage l'agence, le client ou l'argent.
Phase 10 : on construit les **contrats, les contrôles et l'interface**. Aucun compte réel n'est créé, aucun domaine acheté, aucun service payant activé, aucun site déployé,
aucune migration appliquée à un Supabase distant (celui de HEALTH PLATFORM n'est jamais touché), aucun appel externe.

## Architecture

| Élément | Emplacement |
|---|---|
| Agent (tâche `prepare_package`, A1) | `src/agents/client-onboarding/agent.ts` : `intake`, `prepare`, `classify`, `scan` |
| Contrat d'entrée `onboarding-handoff/1.0` | `handoff.ts` (lecture seule, jamais corrigé) |
| Conditions d'entrée | `eligibility.ts` (miroir TypeScript de `agency.onb_entry_problems`) |
| Collecte d'informations | `intake.ts` : catalogue de 15 informations, seules celles qu'exige le projet vendu sont obligatoires |
| Cahier des charges | `specification.ts` : généré depuis le devis accepté ; classement des demandes ; note vers le Sales Manager |
| Plan de réalisation | `project-plan.ts` : jalons, tâches, dépendances, détection de cycle |
| Infrastructure (contrats) | `infrastructure.ts` : passerelle **désactivée**, plans Vercel / Supabase / domaine, détecteur de secrets, validation d'accès |
| Mise en production, tests, livraison | `deployment.ts`, `testing.ts` (15 contrôles), `delivery.ts` (8 éléments, procès-verbal) |
| Validations du client | `validation.ts` (schémas, `interpretSilence`, contrôle des fichiers déposés) |
| Règles de statuts (miroir de la base) | `rules.ts`, comparé sur les 10 × 10 × 2 combinaisons |
| Accès aux données | `repository.ts` : `OnboardingRepository` (agent) et `OnboardingAdminRepository` (actes humains) |
| Migration | `supabase/migrations/20261201000014_client_onboarding.sql` (**locale seulement**, 17 tables `onb_*`) |
| Interface | `/onboarding`, `/onboarding/[id]`, téléchargement d'un document (pièce jointe isolée) |
| Démonstration fictive | `npm run demo:onboarding` |

Rôles : `app_prospecting` (l'agent et les pages en lecture), `app_admin` (actes humains, identité déclarée dans `agency.admins`), `app_production` (aucun accès aux tables d'onboarding).
La tâche `prepare_package` est traitée par le runner de prospection (zones prospection et préparation) ; `provision` reste hors de ce runner, inchangée.

## Conditions d'entrée (refus sinon, en SQL **et** en TypeScript)

Un projet n'est ouvert que si, simultanément : le dossier de transfert est validé et de la bonne version ; le dossier commercial est complet ; l'opportunité n'est ni perdue ni annulée ;
le devis accepté est la version enregistrée dans le dossier (même empreinte SHA-256 du contenu) ; l'accord du client est enregistré sur cette empreinte ; l'acompte exigé est d'au moins 50 %
du total ; le montant **confirmé** atteint l'acompte exigé ; chaque paiement confirmé l'est par un administrateur déclaré. Un paiement **déclaré** ne compte jamais.
La base (`onb_entry_problems`, déclencheur `onb_projects_guard`) a le dernier mot : aucun agent, aucun appel direct ne les contourne. Les conditions sont **revérifiées à chaque étape**
et à chaque passage de l'agent : si le contrat se dégrade (devis modifié, paiement annulé…), le projet est **bloqué** et un humain est appelé ; seul un humain lève le blocage.
Les refus sont consignés une fois, avec leurs motifs, et passent en fin de file pour ne pas bloquer les dossiers suivants.

## Cycle de vie

`intake → collecting → specification → development → testing → client_validation → launch_ready → launched → delivered` (+ `cancelled`).

| Passage | Condition (vérifiée par la base) | Qui |
|---|---|---|
| → collecting, specification | informations indispensables reçues | l'agent peut avancer ces deux étapes |
| → development | cahier des charges **validé par l'agence ET approuvé par le client** (version exacte), aucune fonctionnalité hors périmètre | humain |
| → testing | plan existant, aucune tâche bloquée, **toute la réalisation terminée** | humain |
| → client_validation | rapport de tests définitif, aucun point bloquant | humain |
| → launch_ready / launched | validations « prévisualisation » et « contenus » du client, configurations techniques prêtes, **accord + acompte ≥ 50 % confirmé** | humain |
| → delivered | validation finale du client, aucun point bloquant, **solde intégral confirmé par un humain**, documents de livraison prêts, **procès-verbal signé** | humain |

Les corrections vers l'arrière sont des actes humains. L'annulation exige un motif.

## Périmètre vendu

Le cahier est lié à l'empreinte du devis accepté et ne contient que les services vendus. Une demande du client est consignée puis classée : l'agent ne conclut **jamais** « inclus ». Il ne sait
que reconnaître clairement hors périmètre (boutique en ligne, application mobile, etc.) ; la demande est alors **transmise au Sales Manager** (note `agent_note` sur l'opportunité, sans aucun prix)
pour être chiffrée dans un nouveau devis. Seul un humain, en citant la ligne du devis qui la couvre, classe une demande « dans le périmètre ». Un cahier contenant une fonctionnalité hors périmètre ne peut pas être validé.

## Collecte d'informations

Quatre statuts : **Reçu et vérifié**, **Reçu, à vérifier**, **Manquant**, **Non applicable** (motif exigé). Rien n'est inventé : sans source (déclaration du client, document, saisie humaine, dossier commercial),
une information reste « manquante ». Seul un humain vérifie ; modifier le contenu d'une information vérifiée la remet « à vérifier ». Documents : PDF, images, texte, 5 Mo au plus, type et SHA-256 contrôlés,
immuables, téléchargés en pièce jointe (`nosniff`, CSP `sandbox`), jamais interprétés ; un document n'est servi que pour le projet de l'URL.

## Comptes et infrastructure (contrats uniquement)

Les comptes (domaine, Vercel, Supabase seulement si le projet l'exige) **appartiennent au client** ; l'agence n'est que collaborateur limité (lecture ou collaborateur, jamais propriétaire),
temporaire (expiration ≤ 90 jours) et révocable, par invitation officielle. Jamais de mot de passe demandé. Les configurations sont des brouillons (`onb_tech_configs`) : aucun secret n'y est admis
(refusé par la base et par `assertNoSecrets`), les références protégées (dont le projet Supabase de HEALTH PLATFORM, `onb_protected_refs`) sont refusées. La passerelle
(`DisabledInfrastructureGateway`) refuse chaque opération externe avec `ExternalCallsDisabledError`.

## Validations du client

`onb_validations` : ajout seul, humain seulement, auteur nommé, canal, **preuve**, date, version exacte. Cahier, maquette, prévisualisation, contenus, validation finale. **Le silence du client n'est jamais
une validation** (`interpretSilence`) : sans décision explicite enregistrée, rien n'est validé.

## Tests avant livraison

Liste de 15 contrôles (responsive, navigation, contenu, fonctionnel, qualité, sécurité, intégrations). Les contrôles de protection (secrets exposés, données de démonstration, HTTPS) sont
**toujours bloquants**. L'agent ne peut consigner qu'un résultat automatique pass/fail ; un rapport figé est immuable ; un nouveau rapport est préparé après correction. **Les résultats sont consignés,
pas exécutés sur un site réel** (voir limites).

## Finances et livraison

L'agent **ne peut pas confirmer un paiement** (cela se fait dans « Ventes », par un humain). Lancement : accord + acompte ≥ 50 % confirmé. Livraison finale : solde intégral confirmé par un humain,
validation finale, aucun point bloquant, 8 éléments de livraison prêts (site, domaine, accès, documentation, maintenance, sauvegarde, rapport, support), procès-verbal signé (empreinte figée).
Tant que le solde n'est que **déclaré**, la livraison est refusée par la base.

## Historique

`onb_events` : ajout seul, auteur (humain, agent, système) posé par la base (non falsifiable), dédoublonnage ; les changements de contenu ne conservent que les **noms** des colonnes modifiées.

## Interface

`/onboarding` : clients actifs, nouveaux dossiers, informations manquantes, cahiers à valider, en développement, validations client en attente, projets bloqués, prêts pour la livraison, livrés ;
dossiers refusés avec leurs motifs ; filtres, tri, recherche. `/onboarding/[id]` : profil, dossier commercial et devis accepté, état des paiements, collecte, documents, cahier, demandes, plan, tâches,
configuration technique, validations, tests, livraison, historique. Chaque acte engageant exige une case de confirmation explicite.

## Tests

`onboarding-rules` (unité), `onboarding-db` (SQL, RLS, permissions, isolation, documents, secrets, silence), `onboarding-flow` (cycle complet, solde déclaré ≠ confirmé), `onboarding-agent` (idempotence,
reprise sur incident, périmètre, tâches, aucun appel externe), `onboarding-boundaries` (frontières du code source et de la migration). Interface parcourue dans un navigateur (copie isolée, base fictive,
ordinateur et téléphone).

## Limites restantes et intégrations à activer

- **Non activés** : création réelle de projets Vercel et Supabase, invitations de collaborateurs, achat et configuration DNS, vérification de propriété d'un domaine, contrôle HTTPS réel, déploiement
  (tâche `provision` de la zone production, inchangée). Chacun passera par la passerelle d'infrastructure, avec accord explicite et jamais sur le projet Supabase de HEALTH PLATFORM.
- Les tests sont **consignés** (par un humain ou une vérification automatique sur des artefacts fournis), non lancés sur un site déployé.
- Un avenant (nouveau devis pour une demande hors périmètre) exige un **nouveau dossier de transfert** ; le rattachement automatique à un projet existant n'est pas construit.
- Pas d'authentification du tableau de bord (comme les phases précédentes) ; pas de portail client : les décisions du client sont enregistrées par un humain avec preuve.
- Procès-verbal : empreinte figée, pas de signature électronique ni de rendu PDF. Pas de notifications. Interface en français seulement. Aucun modèle de langage : cahier issu de gabarits.
- Migration locale uniquement (PGlite) : non appliquée à un Supabase distant ; la recette sur Postgres réel reste à faire.
- Barrières historiques : `production_projects` (migration 6) exige toujours le paiement complet pour `live` ; l'onboarding autorise le lancement dès l'acompte (décision D-055) et refuse la livraison sans solde.
