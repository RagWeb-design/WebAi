# Agency Command Center (phase 11)

Le centre de contrôle est le **cerveau opérationnel** de l'agence : il montre ce qui se passe dans les huit agents, coordonne la file existante, rassemble les validations humaines, suit les incidents et
mesure l'activité. Il **n'exécute aucun agent, n'envoie aucun message, ne confirme aucun paiement, ne crée aucune infrastructure**. Il ne remplace aucun module : il les lit et leur transmet des demandes.

- Module : `src/agents/agency-orchestrator/` — Interface : `src/app/command-center/` — Migration locale : `supabase/migrations/20261201000015_command_center.sql` (jamais appliquée à distance).
- Démonstration fictive : `npm run demo:command-center` (après `npm run demo:onboarding`, serveur arrêté).

## ⚠ Sécurité : ce n'est pas une authentification

Les rôles décrits ci-dessous reposent sur l'**identité déclarée** dans la base locale (`agency.admins`). Ce n'est **pas** une authentification fiable : n'importe qui atteignant le serveur agit sous cette identité.
Les rôles **préparent** la future authentification (une identité vérifiée viendra alimenter `cmd_members.user_id`), ils ne la remplacent pas. **Tant qu'elle n'est pas construite, le système n'est pas
sécurisé pour un usage public** et le tableau de bord ne doit jamais être exposé sur Internet. Un bandeau le rappelle dans l'interface.

## L'orchestrateur n'est pas un agent

Il ne figure pas dans le registre `AGENTS` (test de frontières). Il n'a ni contrat ni zone d'autorisation. Une passe (`Orchestrator.tick`, déclenchée à la main depuis le tableau de bord ou un script) fait, dans l'ordre :

1. **Verrou** : un seul orchestrateur à la fois (`cmd_acquire_lock`, bail court : un orchestrateur planté perd son verrou tout seul).
2. **Reprise sur incident** : tâches dont le bail a expiré remises en file (`agency.requeue_expired_jobs`, existante), demandes « en cours de dépôt » abandonnées remises à « à déposer ».
3. **Observation** : chaque tentative terminée (réussie ou non) devient une ligne du journal ; les échecs ouvrent ou font croître un incident (une seule fois par tentative) ; tâches bloquées, incohérences et
   chaînes cassées sont signalées ; les validations en attente produisent une notification (une seule par objet et version).
4. **Réparation de chaîne** : un dossier de recherche complet sans tâche `build_demo` reçoit exactement la tâche que l'agent aurait créée (même clé d'idempotence : jamais de doublon).
5. **Dépôt** : les demandes sont triées (priorité, âge), leurs conditions vérifiées (prospect non arrêté, prérequis présent, aucune tâche équivalente active, dépendance satisfaite), puis déposées dans la file.

### Une seule file

La file reste `agency.jobs`. Le centre ne crée **aucune seconde file** : `cmd_dispatches` est une table de **demandes** que seul l'orchestrateur transmet à `agency.enqueue_job` (idempotent, clé unique).
Les runners existants continuent de réclamer leurs tâches comme avant et ne lisent jamais `cmd_dispatches`.

### Dépendances : seulement celles des contrats

Les liens **automatiques** sont dérivés des champs `produces`/`consumes` des contrats d'agents (`dependencies.ts`) : Prospector → Website Auditor (`audit`), Website Auditor → Business Research (`research`),
Business Research → Website Builder (`build_demo`), Website Builder → Demo Publisher (`publish_demo`). Les passages de relais **humains** ne sont jamais automatiques et sont étiquetés comme tels :
Demo Publisher → Outreach (message préparé puis validé), Outreach → Sales Manager (réponse du prospect, opportunité), Sales Manager → Client Onboarding (devis accepté, acompte confirmé, dossier validé).
Aucune dépendance n'est inventée (test de frontières).

### Autorisations des agents préservées

- Seules `audit`, `research` et `build_demo` peuvent être planifiées depuis le centre (`MANUAL_DISPATCH_STEPS`). `provision` est **interdite** (refus en TypeScript, `CHECK` et politiques SQL).
- Un agent de préparation (Outreach, Sales Manager, Onboarding) n'est jamais transformé en exécutant externe : l'orchestrateur ne les appelle pas et n'importe aucun runner ni gateway.
- Aucune étape de la zone « production » n'est relancée ni suspendue par le centre (politiques de lecture et d'écriture sur `agency.jobs` pour `app_admin` : `step <> 'provision'`).

### Priorités, verrous, reprises, délais

| Mécanisme | Réalisation | Limite honnête |
|---|---|---|
| Priorité (1 = la plus haute) | Ordonne le **dépôt** dans la file | Les runners réclament toujours dans l'ordre de la file (FIFO) : la priorité ne change pas l'ordre d'exécution d'une tâche déjà déposée |
| Dépendance entre demandes | `afterDispatchId` : la demande attend la fin de l'autre ; si elle échoue, elle est refusée avec motif | Seulement entre demandes du centre |
| Verrous | Verrou d'orchestrateur à bail ; `unique` sur les demandes équivalentes ; clés d'idempotence de la file | — |
| Idempotence | `requestKey` unique par demande ; relance = même clé et même empreinte que la tâche d'origine | — |
| Relances | 3 manuelles au plus par tâche ; refus si erreur permanente, prospect arrêté, tâche équivalente active | Les essais automatiques restent bornés par `max_attempts` de la tâche |
| Délais | Tâche en file sans départ depuis 30 min : « bloquée » (incident) ; bail expiré : reprise par `requeue_expired_jobs` | Le centre **ne tue pas** un runner en cours |
| Suspension | `available_at = 'infinity'` + ligne `cmd_job_holds` : aucun runner ne la réclame | Concerne uniquement les tâches **en file** ; pas d'interruption d'une tâche qui tourne |
| Annulation | Uniquement `queued`, `failed`, `needs_human` ; la trace (tentatives) est conservée | Pas de suppression |
| Journal | `cmd_job_runs` (alimenté par déclencheur sur `agency.jobs`) : début, fin, durée, résultat, erreur, exécutant | — |

## Pages

| Page | Contenu |
|---|---|
| `/command-center` | Activité générale (prospects → livraison), agents, commerciale, opérationnelle, entonnoir. Compteurs réels ; finances seulement pour `finance.view`, **uniquement paiements confirmés** |
| `/command-center/agents`, `/agents/[id]` | Registre des 8 agents : état **opérationnel** (en cours, en attente, disponible, non branché) et état de **santé** (sain, dégradé, en échec, inconnu) toujours séparés ; statistiques, tentatives récentes, incidents |
| `/command-center/workflow` | Flux Prospector → … → Onboarding, étapes cliquables, liens automatiques vs relais humains étiquetés |
| `/command-center/approvals` | File **dérivée** des modules (builder, outreach, devis, dossier de transfert, cahier des charges) + historique en ajout seul ; chaque décision est liée à la version exacte vue ; paiements, livraison et partage : liens seulement |
| `/command-center/monitoring`, `/monitoring/[id]` | Incidents : gravité, origine, filtres, recherche, responsable, commentaires, résolution (note obligatoire), réouverture, historique |
| `/command-center/tasks`, `/tasks/[id]` | Filtres agent/statut/priorité/type/dates/prospect/recherche ; planifier, relancer, suspendre, reprendre, annuler ; tentatives |
| `/command-center/projects` | Projets d'onboarding en lecture, renvoi vers `/onboarding/[id]` (aucune donnée dupliquée) |
| `/command-center/analytics`, `/analytics/export` | Indicateurs par période ; export CSV (UTF-8 avec BOM, cellules neutralisées contre l'injection de formules) |
| `/command-center/team` | Membres, rôles, matrice des droits |
| `/command-center/notifications`, `/search` | Notifications dédupliquées par rôle ; recherche globale (prospects, projets, incidents, tâches) |

## Incidents

Origines : échec d'agent, tâche bloquée, délai dépassé, dépendance manquante, incohérence de données, tentative interdite, signalement humain. Gravité : faible, moyenne, haute, critique.

- **Un incident n'est jamais masqué** parce qu'une nouvelle tentative a réussi : le système ne peut que compter les occurrences et **augmenter** la gravité. Il ne résout, n'acquitte ni ne rétrograde jamais.
- Seuls des humains (`incidents.manage`) prennent en compte, assignent, commentent, résolvent (note d'au moins 5 caractères) et rouvrent. Une récidive après résolution ouvre un **nouvel** incident (l'ancien reste résolu, avec son historique) ; seul un humain peut rouvrir un incident existant.
- Empreinte unique parmi les incidents non résolus ; journal en **ajout seul** ; aucune suppression.

## Validations humaines

La file n'est **pas stockée** : elle est recalculée depuis les tables des modules (une seule source de vérité). Chaque décision (`approved`, `rejected`, `correction_requested`, `suspended`, `released`) est consignée
dans `cmd_approval_decisions` (ajout seul) avec la **version exacte** vue (empreinte du contenu). Si l'objet change ensuite, la décision reste dans l'historique marquée « plus valide » et l'objet revient dans la file.
La décision est **exécutée dans le module d'origine** avec ses propres règles (un refus du module annule la transaction). Approuver un message Outreach ne l'envoie jamais ; valider un devis ne confirme aucun paiement.
Les paiements, la livraison et le partage ne se décident pas ici : le centre renvoie vers leur module.

## Rôles et droits

Six rôles, 21 droits. La matrice est écrite dans `cmd_role_permissions` (la base fait foi, via déclencheurs) et reprise dans `policies.ts` ; un test compare les deux.

| Droit | Super admin | Admin | Resp. commercial | Resp. technique | Chef de projet | Observateur |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Lecture (tableau de bord, agents, tâches, validations, incidents, projets, analyses, recherche, notifications) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Planifier / contrôler des tâches | ✓ | ✓ | — | ✓ | — | — |
| Décider : builder | ✓ | ✓ | — | ✓ | — | — |
| Décider : outreach, devis et dossier de transfert | ✓ | ✓ | ✓ | — | — | — |
| Décider : cahier des charges (onboarding) | ✓ | ✓ | — | — | ✓ | — |
| Voir les chiffres financiers / confirmer | ✓ | ✓ | ✓ | — | — | — |
| Gérer les incidents | ✓ | ✓ | — | ✓ | — | — |
| Exporter les analyses | ✓ | ✓ | ✓ | — | — | — |
| Voir l'équipe | ✓ | ✓ | ✓ | ✓ | — | — |
| Gérer l'équipe | ✓ | — | — | — | — | — |

Amorçage : le premier humain déclaré devient super administrateur **seulement si la table est vide** ; le dernier super administrateur actif ne peut être ni rétrogradé ni désactivé. Une tentative sans droit
est refusée par le serveur (même en appelant l'adresse directement), consignée dans l'historique et signalée comme incident.

## Données financières

Les chiffres d'affaires, acomptes et soldes ne viennent **que** de `agency.sales_payments` au statut `confirmed` (confirmé par un humain dans le Sales Manager), par **devise** (jamais additionnés entre devises).
Le centre ne les écrit jamais (test de frontières). Aucun chiffre n'est simulé : un compteur vide affiche 0.

## Analyses : pas de double comptage

Chaque prospect, opportunité ou projet est compté **une fois** par indicateur (`count(distinct …)`) ; les audits (lignes) sont comptés à part. Le taux de conversion est une cohorte (opportunités créées dans la
période dont le devis est accepté, sur les opportunités créées dans la période). Les périodes sont des bornes inclusives en jours (UTC) ; les « photos » d'état (projets actifs, bloqués) sont toujours courantes.

## Données et traces

12 tables `cmd_*`, toutes avec sécurité par ligne. Les événements, tentatives, incidents (et leur journal), décisions et lectures sont en **ajout seul** (déclencheurs). Rien n'est supprimé : l'annulation d'une tâche
conserve ses tentatives. La migration n'est appliquée qu'en local (PGlite) ; aucune référence à un projet distant, jamais au projet Supabase de HEALTH PLATFORM.

## Tests

| Fichier | Couvre |
|---|---|
| `tests/command-db.test.ts` | schéma, RLS, ajout seul, gardes, amorçage, verrous, suspension |
| `tests/command-orchestrator.test.ts` | passes, dépendances, priorités, relances, reprise, incidents jamais masqués, chaînes, idempotence |
| `tests/command-approvals.test.ts` | file dérivée, version exacte, invalidation, suspension, exécution dans les modules |
| `tests/command-rules.test.ts` | matrice des droits (TS = SQL), états opérationnel/santé, refus de relance, validation |
| `tests/command-analytics.test.ts` | comptages distincts, périodes, devises, finances réservées, export CSV |
| `tests/command-boundaries.test.ts` | aucun réseau, aucun envoi/paiement/infrastructure, une seule file, `provision` jamais planifiable, migration locale |
| `tests/command-browser.test.ts` | vrai Chromium + vrai serveur sur base fictive isolée : 11 pages à 1280 et 390 px, parcours incident et planification, export, vue observateur |

## Limites connues

- Pas d'authentification (voir plus haut). Les rôles sont prêts, l'identité ne l'est pas.
- La priorité ordonne le dépôt ; les runners restent FIFO. Une tâche qui tourne ne peut être ni interrompue ni suspendue.
- L'orchestrateur n'est **pas planifié** : une passe est lancée à la main (bouton ou script). Un déclencheur périodique viendra avec l'infrastructure.
- Le centre ne lance pas les runners (aucun agent n'est exécuté par lui) ; il observe et coordonne leur file.
- La santé d'un agent est calculée sur une fenêtre de 24 h avec un échantillon minimal de 3 tentatives ; en dessous : « inconnu » (jamais « sain » par défaut).
- Opérations non activées : envoi réel de messages, paiement, création de comptes, domaines, déploiement, Supabase distant.
