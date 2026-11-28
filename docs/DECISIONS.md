# Décisions techniques

Format : décision, raison, conséquence. Nouvelles décisions en bas.

## D-001 · Un seul paquet npm, frontières imposées par des tests
Un monorepo à workspaces ajoute de la complexité pour un projet à une personne. La séparation
prospection / production est imposée par des tests sur le code source (`tests/boundaries.test.ts`) et par
deux points d'entrée distincts (`src/runners/`).
Conséquence : si le projet grossit, le découpage en paquets reste possible sans changer les règles.

## D-002 · TypeScript 5.9 et non 7
TypeScript 7 (port natif) est sorti, mais Next.js 16, Vitest et les types Node 22 sont validés avec la
branche 5.x. Choix prudent. À réévaluer quand l'écosystème l'aura adopté.

## D-003 · PGlite pour le développement et les tests, pas Docker
Docker n'est pas disponible dans l'environnement de développement actuel, et la pile locale de Supabase
en dépend. PGlite est un vrai Postgres compilé en WASM : les migrations SQL (compatibles Supabase) sont
testées sur le moteur réel, sans aucun accès réseau ni projet distant. La couche d'accès aux données est une
interface SQL minimale (`query(sql, params)`), implémentée par PGlite en développement et par `pg` vers le
projet Supabase dédié.
Conséquence : les rôles Supabase (`anon`, `authenticated`, `service_role`) sont simulés dans la base de test.

## D-004 · Aucun Supabase existant n'est utilisé
Le développement n'utilise ni les connecteurs Supabase déjà configurés dans Claude, ni un projet qui
appartient à un autre produit. Seul un projet dédié à AI Web Agency sera connecté, après approbation des
migrations.

## D-005 · Garde d'environnement par motifs
Le runner de prospection refuse de démarrer si une variable correspond à un motif de secret
d'infrastructure (`VERCEL_*TOKEN`, `SUPABASE_ACCESS_TOKEN`, `REGISTRAR_*`, `CLIENT_*_TOKEN`, `STRIPE_*`).
C'est une défense en profondeur : ces secrets ne doivent pas exister dans son environnement.

## D-006 · Pas d'ESLint à ce stade
`tsc --noEmit` en mode strict (avec `noUncheckedIndexedAccess`) et les tests couvrent le besoin actuel. Un
linter pourra être ajouté si l'équipe grandit.

## D-007 · Identifiants de code en anglais, interface en français
Les statuts, tables et étapes de tâche sont en anglais (`snake_case`) ; les libellés affichés sont en français
(`STATUS_LABEL_FR`).

## D-008 · Schéma `agency` isolé et rôles applicatifs
Toutes les tables sont dans un schéma absent des schémas exposés par l'API Data de Supabase : rien n'est joignable
depuis un navigateur. Trois rôles (`app_prospecting`, `app_production`, `app_admin`) portent la séparation des
privilèges dans la base elle-même. Un humain est reconnu par `agency.is_admin()` (rôle `app_admin` + utilisateur
déclaré), pas par un claim JWT : aucun rôle ne peut se faire passer pour un humain en positionnant une variable.
Conséquence : le tableau de bord se connecte avec `DATABASE_URL_ADMIN` côté serveur et annonce l'utilisateur
vérifié via `set_config('app.admin_user_id', …)` dans chaque transaction.

## D-009 · Journal sans clé étrangère
`events.business_id` et `job_id` sont des identifiants opaques. Une clé `ON DELETE SET NULL` modifierait le journal
et bloquerait l'effacement d'un prospect après opposition. Le journal ne contient aucune donnée personnelle.

## D-010 · `gen_random_uuid()` plutôt qu'UUIDv7
UUIDv7 n'est pas natif dans les versions de PostgreSQL de Supabase. Les identifiants sont internes (jamais exposés
publiquement), le coût de localité d'index est négligeable à ce volume. À réévaluer si une table dépasse
plusieurs millions de lignes.

## D-011 · Montants en GNF entiers
`bigint`, sans sous-unité : le franc guinéen n'en utilise pas en pratique.

## D-012 · CHECK plutôt qu'enums Postgres
Les ensembles fermés (statuts, étapes, types) utilisent `CHECK (… in (…))` : plus simple à faire évoluer par migration.
Des tests vérifient qu'ils restent identiques aux listes TypeScript.

## D-013 · Google Places : désactivé par défaut, conditions de stockage à valider
Le client `GooglePlacesProvider` existe et est testé (fetch simulé), mais il n'est utilisé que si
`PROSPECTOR_PROVIDER=google_places` ET une clé est configurée ; l'interface exige en plus une confirmation de
dépense. Chaque requête est facturée, et les champs téléphone et site web relèvent d'un palier plus cher.
**Point juridique ouvert :** les conditions de Google Maps Platform limitent le stockage des contenus de Places
(hors `place_id`). Avant tout usage réel, valider ce que `businesses` et `facts` peuvent conserver et pendant combien
de temps, ou se rabattre sur des sources ouvertes (OpenStreetMap) et la saisie manuelle.

## D-014 · Un runner ne réclame que les étapes dont il a un agent
Découvert à l'usage : un runner autorisé sur `audit` sans agent `audit` marquait les tâches « échec : aucun agent »
et les détruisait. Désormais seules les étapes autorisées ET gérées sont réclamées ; les autres restent en file,
intactes, jusqu'à ce que leur agent existe (test : `tests/prospector-run.test.ts`).

## D-015 · Lancement manuel : mise en file puis traitement local
Le bouton « Lancer » met en file une tâche `discover` puis la traite aussitôt, avec le rôle `app_prospecting` et
l'environnement vérifié par `startProspectingRunner`. C'est une commodité de développement (PGlite n'accepte qu'un
processus). En production, le tableau de bord (rôle `app_admin`) ne fera que mettre la tâche en file ; le runner
séparé la réclamera.

## D-016 · Chromium sans réseau propre, JavaScript désactivé
Le navigateur est le point faible d'un auditeur : il suit des redirections, charge des sous-ressources et exécute du code
hostile. Chaque requête de Chromium est donc interceptée et servie par notre client sécurisé (SSRF, tailles, délais), et
JavaScript est désactivé : « ne jamais exécuter de code fourni par les sites audités » est respecté à la lettre.
Coût assumé : les applications rendues par JavaScript ne sont pas évaluables (signalé, jamais noté mauvais).
Les mesures de mise en page restent fiables sur les sites vitrines classiques, cible commerciale de l'agence.

## D-017 · Les données manquantes ne sont jamais une mauvaise note
Un contrôle impossible à vérifier est `unknown` et sort du calcul ; une catégorie trop peu vérifiée n'est pas notée ; une note
globale n'existe qu'à partir de 35 points évalués ; un verdict positif exige une confiance suffisante. Les seuils (40 %, 35,
55) sont des choix de prudence ajustables dans `scoring.ts`, avec la version de grille enregistrée dans chaque audit.

## D-018 · Réutilisation de `audits` et `scores`
Pas de nouvelle table : la migration 8 étend `agency.audits` (classification, priorité, note globale, scores par catégorie,
captures, confiance, durée, `job_id` unique) et `scores` porte le score d'opportunité. Contraintes de cohérence en base
(« sans site » n'a ni URL ni note ; « analyse impossible » n'a pas de note).

## D-019 · `playwright-core` à la version du Chromium installé
Un seul paquet, `playwright-core`, épinglé à 1.63.0 (la version du navigateur déjà présent dans l'environnement de
développement). Sur Windows : `npx playwright-core install chromium`.

## D-020 · Hôtes privés : liste nominative, réservée aux tests
Au lieu d'un interrupteur global, `NetworkPolicy.allowPrivateHosts` ne nomme que des hôtes fictifs précis ; un site fictif qui
redirige vers `169.254.169.254` ou `localhost` reste bloqué. Un test de frontières interdit cette option hors tests, fixtures
et démonstration hors ligne.
