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

## D-021 · Trois niveaux de fiabilité, jamais mélangés
Chaque information du dossier est CONFIRMÉE (valeur observée dans une source identifiée, avec l'extrait qui la prouve),
SUPPOSÉE (hypothèse qui cite ses fondements, confiance plafonnée à 0,75, jamais substituée à un fait confirmé) ou INCONNUE
(aucune valeur, une raison). « Aucune affirmation sans preuve » est appliqué trois fois : au code (`validateFacts`,
`validateDossier`), aux contraintes `CHECK` de la migration 9, et à une contrainte DIFFÉRÉE qui fait échouer la transaction
si un fait confirmé n'a aucune preuve. Une affirmation commerciale de l'entreprise (« le meilleur… ») est observée mais
marquée « déclarée » : elle n'est pas vérifiée.

## D-022 · Contradictions : conservées, jamais arbitrées
Deux valeurs différentes pour une information à valeur unique (année de création, adresse…) sont gardées toutes les deux
avec leurs sources, marquées en conflit, et leur confiance est réduite (×0,8). Les valeurs COMPATIBLES (« Rue A, Conakry »
et « Rue A, Conakry, GN ») ne sont pas une contradiction : elles sont fusionnées. Le dossier ne tranche jamais : un humain le fait.

## D-023 · D-013 reste ouverte : aucune donnée Google Places dans les dossiers
La recherche ne réutilise automatiquement AUCUNE donnée issue de Google Places (adresse, téléphone, catégorie, page sociale).
Quatre verrous : (1) la migration 9 exclut `google_places` des fournisseurs de source ; (2) `mergeObservations` rejette toute
source restreinte ; (3) le fournisseur interne ne reprend rien d'une fiche Places ; (4) le dépôt ne charge pas les faits
`google_places`. Seuls restent utilisés l'adresse du site Internet (savoir où chercher) et le nom (graine, jamais enregistré
comme fait). Le site officiel de l'entreprise, lui, est une source publique distincte et reste lu. Conséquence assumée : pour
un prospect Places sans site, le dossier est vide jusqu'à ce que la question juridique soit tranchée. Le dossier le dit
(`restricted_excluded`, limite affichée).

## D-024 · Un dossier incomplet ne déclenche pas de démonstration
Seul un dossier COMPLET (score ≥ 65 ET nom confirmé, offre confirmée, un moyen de contact confirmé) met en file `build_demo`
(liée au dossier par `dossierId`). Un dossier incomplet s'arrête, visible dans `/research` : on ne construit pas une démo sur
des informations manquantes. La recherche ne remet jamais en file `audit` ni `research` : aucune boucle entre agents.
La complétude mesure la QUANTITÉ d'informations fiables, pas la qualité de l'entreprise (formule `completeness-1.0.0`, 17
critères pondérés sur 100, hypothèse 0,3, contredit 0,5, inconnu 0).

## D-025 · Sources indépendantes
Plusieurs pages d'un même site ne sont pas des témoins indépendants : on ne retient que la meilleure preuve par origine
(nom d'hôte, sinon fournisseur). Seules des origines différentes (site officiel + annuaire) renforcent la confiance.

## D-026 · Fournisseurs : gratuits et locaux d'abord, le reste désactivé
Actifs par défaut : fiche interne et site officiel (lu via le client sécurisé de l'Auditor : SSRF, robots.txt, tailles,
délais). Aucun annuaire ni registre réel n'est branché : tout fournisseur exigeant une clé ou une dépense reste désactivé.
Les réseaux sociaux ne sont jamais consultés : seuls les liens que l'entreprise publie sur son site sont notés. Un annuaire
fictif local sert aux tests (`RESEARCH_PROVIDERS=…,directory_fixture`). `social_links`, `directory` et `institutional` sont
des valeurs réservées du schéma, sans fournisseur réel.

## D-027 · Format du dossier versionné, sortie Builder distincte
Le dossier (`schema_version`) et la sortie du futur Website Builder (`builder_output.version`) sont versionnés (semver) et
validés par zod + cohérence croisée à l'écriture ET à la lecture. Un Builder refuse une version majeure inconnue. Voir
docs/RESEARCH-DOSSIER.md.

## D-028 · Un vrai site statique, généré depuis une configuration validée
Une démonstration est un site HTML/CSS/JavaScript (quelques Ko), pas une maquette ni un projet d'hébergement. Le moteur de rendu ne lit
jamais le dossier brut : il reçoit une configuration structurée et versionnée (`config_version` 1.0.0, schéma zod) où CHAQUE texte porte
sa provenance (confirmé, déclaré, généré, emplacement, fiche). Choix assumé : pas de build Next.js par prospect (lent, dépendances,
surface d'attaque) ; le site statique est trivial à publier plus tard chez le client (Vercel statique), sans reconstruire.
Le Builder est l'agent n° 4 du registre (phase 6 du projet).

## D-029 · Aucun contenu inventé : trois verrous
(1) le planificateur n'écrit que des faits CONFIRMED (les hypothèses du dossier ne servent qu'à choisir le style) ; (2) `assertGrounded`
refuse tout texte, prix ou numéro de bouton qui n'est pas contenu dans un fait confirmé cité, AVANT la génération ; (3) la validation
statique relit les pages générées et refuse tout chiffre, adresse électronique ou affirmation commerciale (« certifié », « depuis »,
« leader »…) absent de la configuration. Un fait contredit n'est jamais publié (ni l'une ni l'autre valeur) : la version interne les
montre « À confirmer ». Les textes de gabarit (« Nos services ») sont marqués `generated` et ne peuvent contenir aucun chiffre.

## D-030 · Pas d'image, de logo ni de témoignage de tiers
Les droits ne sont pas acquis : aucune image, aucun logo (même celui du site de l'entreprise) ni aucun avis client n'est repris. Des
emplacements « à fournir » apparaissent dans la version interne ; les visuels sont des formes générées (dégradés). Les images du CLIENT
sont acceptées par un chemin dédié : PNG, JPEG, WebP seulement (signature vérifiée, pas de SVG), taille bornée, texte alternatif obligatoire.

## D-031 · Deux versions de chaque site : interne et partageable
La version « interne » montre les emplacements « À confirmer » et la provenance (« déclaré par l'entreprise ») ; la version « partageable »
n'en contient aucun et omet les sections sans donnée. Les deux sont générées et vérifiées. La partageable n'est servie par la prévisualisation
qu'après validation HUMAINE de la version (403 sinon). Tout porte « Démonstration non officielle », `noindex, nofollow, noarchive`,
`robots.txt` interdisant tout, et une politique CSP stricte.

## D-032 · Validation en deux temps, dans un vrai navigateur
Statique (structure, SEO de base, accessibilité, liens, formulaires, images, poids, sécurité, véracité) puis Chromium sur un serveur local
éphémère, sans accès réseau (tout ce qui n'est pas ce serveur est refusé) : 390, 768 et 1280 px, débordement, menu, navigation, clavier,
formulaire, erreurs de console, performance mesurée, captures. Découvert à l'usage : des attributs `style` en ligne étaient bloqués par
la CSP ; ils ont été supprimés et la règle est vérifiée statiquement. Verdicts : réussi, avec avertissements, partiel (navigateur absent),
échec. Une version « échec » ou « partielle » ne peut pas être validée (contrainte SQL).

## D-033 · Une démonstration reste locale ; la validation est humaine
Aucune URL publique, aucun déploiement, aucun domaine, aucun projet Vercel ou Supabase : l'agent n'a ni clé ni droit pour cela et ne
met en file AUCUNE suite (pas de `publish_demo` : l'autorisation de partage externe appartient à un humain, étape ultérieure). L'historique
des versions est immuable ; seul l'avis humain (validée / à corriger) change, exige `agency.is_admin()` et l'identité de l'humain connecté.
Seul un humain peut passer la configuration à « prête » (garde SQL). Les règles commerciales existantes (acompte de 50 %, solde avant
livraison, propriété du client) ne sont pas touchées.

## D-034 · Idempotence : par tâche et par contenu
Une tâche = une version (`job_id` unique). Même dossier + même configuration (empreinte SHA-256) = pas de nouvelle version ; une relance
explicite (`force`) en crée une, et la validation précédente ne la couvre pas. Les fichiers vont dans un dossier dérivé du contenu, écrit
de façon atomique. Un navigateur indisponible est une erreur passagère (nouvelles tentatives) ; à la dernière, la version est enregistrée
« partielle ». Un dossier sans offre ni contact confirmé demande un humain au lieu de produire un site vide.

## D-035 · Sortie par proxy : optionnelle, liste d'hôtes fermée, jamais par défaut
Pour l'environnement cloud (DNS résolu par le proxy), `NetworkPolicy.egressProxy` ajoute un transport CONNECT + TLS vérifié. Le mode normal est inchangé
(DNS local, adresses publiques validées, épinglage) ; `HTTPS_PROXY` n'active jamais le mode proxy ; seul `scripts/real-test.ts` peut le fournir. Voir docs/EGRESS-PROXY.md.

## D-036 · L'épinglage d'IP est remplacé, pas simulé
Sans visibilité sur l'adresse contactée, on ne prétend pas valider d'IP : la protection repose sur des noms d'hôte exacts, vérifiés avant le proxy et à chaque
redirection, plus les contrôles de forme. Le risque résiduel (DNS d'un hôte autorisé pointé vers l'interne) est documenté et conditionne l'activation (D-037).

## D-037 · Pas d'activation sans démonstration
Le verrou `egress-check` exige le refus de toutes les destinations internes ET la démonstration du blocage des noms résolus en privé. Cette seconde partie est
non démontrable de l'extérieur : le mode reste inactif jusqu'à décision humaine explicite. Un refus du proxy n'est jamais réessayé ni contourné ; il est
rapporté comme une limite de l'environnement, pas comme un défaut du site.

## D-038 · Mode instantané local : importer, ne jamais se connecter
Pour tester une entreprise réelle quand le réseau de l'environnement ne peut pas être démontré sûr (D-037), le contenu est capturé par le navigateur de
l'utilisateur et importé (SHA-256 vérifié, domaine exact, 8 pages au plus). Un client sans réseau (`SnapshotFetcher`) remplace le client sécurisé pour
l'Auditor et Research ; il n'a aucun moyen d'accès réseau (imports testés), l'exécution a lieu dans un espace réseau vide dont l'absence de réseau est
PROUVÉE avant toute étape. Ce qui n'est pas importé reste inconnu ; aucun résultat DNS, TLS, délai ou disponibilité n'est fabriqué ; aucun verdict positif
n'est attribué. Aucun verrou SSRF ni le mode proxy n'est touché. Voir docs/SNAPSHOT.md.

## D-039 · Validation humaine et autorisation de partage : deux décisions
La validation d'une version (Builder, migration 10) dit « cette version est bonne » ; l'autorisation de partage (Publisher, migration 11) dit « on peut la montrer à l'extérieur, jusqu'à telle date ». Deux
tables, deux actes humains, révocable et expirante. La seconde exige la première (version validée, dernière, vérifiée) mais ne la remplace jamais ; la base l'impose, l'agent le revérifie.

## D-040 · Export ZIP d'abord ; hébergement préparé mais désactivé
Aucun fournisseur n'est choisi : le registre d'hébergement est vide et figé, l'interrupteur éteint. Une page hébergée exigerait une décision humaine (conditions commerciales), un fournisseur ajouté
au code, une autorisation de périmètre distinct, HTTPS et une expiration. Aucun domaine, projet Vercel/Supabase ni paiement n'est créé par cet agent.

## D-041 · Un export est reconstruit, jamais stocké
Le ZIP est déterministe et reconstruit à chaque téléchargement depuis la version partageable du Builder, puis comparé à l'empreinte enregistrée : une altération, une révocation, une expiration ou une
version obsolète bloquent immédiatement. Seule la version partageable est exportée ; secrets et fichiers interdits sont refusés par liste fermée et par motif.

## D-042 · Désactiver = révoquer
Désactiver une démonstration désactive ses exports et révoque ses autorisations : revenir en arrière exige une nouvelle autorisation explicite. L'historique est en ajout seul (SQL).

## D-043 · L'Outreach prépare, un humain envoie
Aucun envoi, aucun compte connecté (contrainte SQL `account_connected = false`), aucun réseau dans le module. « Envoyé manuellement » est la déclaration d'un humain qui a envoyé lui-même le message validé.
La validation est liée à l'empreinte du texte exact ; toute modification la retire. L'agent n'a ni l'identité d'un humain ni le droit SQL de valider, rejeter, modifier un texte, déclarer un envoi, enregistrer un refus ou une opposition.

## D-044 · Tables dédiées, ancienne table des messages intacte
L'Outreach a ses propres tables (`outreach_*`, migration 12) : l'ancienne `agency.messages` (migration 3) reste réservée aux agents suivants. Suppression, refus, opposition et plafond de relances sont appliqués par la base
(`outreach_contact_blocked`) à l'insertion, à la validation et à l'envoi : le code seul n'est jamais la dernière ligne de défense.

## D-045 · Rien n'est affirmé qui ne soit établi
Chaque phrase sur le prospect vient d'un constat vérifié ou d'un fait CONFIRMÉ sans contradiction, rattaché à sa preuve (ancrage affiché) ; les affirmations sur l'agence viennent d'une liste fermée ; nombres, liens, noms
ne s'inventent pas ; une identité d'expéditeur absente devient un emplacement qui bloque la validation. Les mêmes règles s'appliquent à tout texte, y compris celui d'un futur modèle de langage (aucun n'est appelé aujourd'hui).

## D-046 · Le Sales Manager prépare ; chaque acte engageant est humain
Autonomie A1 (et non A2 : l'agent propose, l'humain valide). Qualification, brouillon de devis, dossier de transfert et alertes d'échéance sont préparés par l'agent ; valider ou envoyer un devis,
enregistrer l'accord du client, déclarer et confirmer un paiement, valider un transfert, fixer un tarif sont des actes humains. Imposé par les privilèges SQL, la RLS et des gardes de déclencheurs
(identité humaine déclarée), pas seulement par le code. Aucune suite n'est mise en file par l'agent.

## D-047 · Montants entiers en unités mineures, sans taux de change
Tous les montants sont des entiers (GNF sans décimale, USD et EUR 2). Chaque devise a ses propres tarifs ; rien n'est converti, rien n'est additionné entre devises (les indicateurs sont par devise).
Une prestation sans tarif dans la devise du devis n'est pas proposée.

## D-048 · Les prix ne viennent que du catalogue humain
Catalogue vide à l'installation. L'agent copie le prix du catalogue (la base refuse un autre prix pour une ligne d'agent) ; fonctionnalité inconnue = point bloquant « à chiffrer » qui empêche la
validation. Remises : catalogue seulement, plafond de l'agent à 0 % par défaut ; dérogations humaines justifiées et consignées ; chaque modification de tarif journalisée.

## D-049 · Version validée = contenu figé et empreinte
Valider un devis enregistre une empreinte SHA-256 du contenu exact lu en base ; texte, lignes, prix et totaux deviennent immuables (déclencheurs). Toute modification crée une nouvelle version ; l'accord
du client est lié à l'empreinte de la version exacte. Une altération directe est détectée par `verifyIntegrity`.

## D-050 · Un paiement ne compte que confirmé par un humain
Déclaré ≠ confirmé. La confirmation exige un humain, une méthode de vérification et un montant vérifié (qui peut différer du déclaré) ; confirmé ou rejeté, le paiement est immuable. Une preuve du client est
une pièce jointe, jamais une confirmation bancaire. Acompte minimal 50 % : plancher inscrit en contraintes, non réductible, arrondi à l'avantage de l'agence. Aucun argent n'est transféré ni prélevé.

## D-051 · Les barrières de production sont étendues, pas dupliquées
`deposit_paid`, `fully_paid` et `has_accepted_deal` (migration 6) considèrent aussi les ventes du Sales Manager, via des fonctions `security definer` en lecture seule : le rôle de production n'obtient aucun
droit sur les tables commerciales. Les gardes existantes (tâche `provision`, projets, déploiements) s'appliquent sans changement.

## D-052 · Le transfert est un dossier validé, pas une création
Le dossier `onboarding-handoff/1.0` est préparé après acompte confirmé, validé par un humain (points bloquants levés, sept informations confirmées), puis immuable. Il ne crée ni compte, ni projet, ni
déploiement : le futur agent Client Onboarding le consommera. Le paiement complet reçu avant le transfert n'avance le statut qu'après la validation du transfert.

## D-053 · L'onboarding prépare ; chaque acte engageant est humain
L'agent 8 accueille le dossier, collecte, génère un cahier en brouillon, un plan, des brouillons de configuration, une liste de tests et un dossier de livraison. Vérifier une information, valider un cahier,
enregistrer une décision du client, passer une étape, consigner un test, signer la livraison : actes humains, imposés par la base (identité déclarée), pas seulement par le code. L'agent ne confirme aucun paiement.

## D-054 · Les conditions d'entrée sont écrites dans la base et revérifiées
`onb_entry_problems` (SQL) et `eligibility.ts` (TypeScript) refusent le projet si le devis n'est pas accepté, si l'accord n'est pas enregistré, si l'acompte confirmé est inférieur à 50 %, si un paiement
n'est pas confirmé par un humain, si le dossier est incomplet ou si le devis ne correspond plus à la version enregistrée (empreinte). Revérifiées à chaque étape et à chaque passage de l'agent : un contrat dégradé
bloque le projet (blocage levable par un humain seulement), il n'est jamais corrigé en silence. Les refus sont consignés une fois et passent en fin de file.

## D-055 · Lancement = acompte confirmé ; livraison = solde confirmé
Le cahier des charges de la phase exige : lancement avec accord et acompte ≥ 50 % confirmé, livraison finale avec solde intégral confirmé. La barrière historique de `production_projects` (migration 6) exige
le paiement complet dès `live` : elle reste inchangée (la zone production n'est pas activée) et n'est pas dupliquée ; l'onboarding n'ajoute que des gardes plus strictes pour la livraison. À reconsidérer
avant d'activer la mise en production réelle.

## D-056 · Contrats et journaux uniquement : aucun appel externe
Aucun compte, projet Vercel ou Supabase, domaine, déploiement ni migration distante. La passerelle d'infrastructure est désactivée (`ExternalCallsDisabledError`), l'agent n'importe aucun réseau ni client de
fournisseur (test de frontières). Les comptes appartiennent au client ; l'agence est collaborateur limité, temporaire (≤ 90 jours) et révocable ; jamais de mot de passe ; aucun secret dans une configuration
(refusé par la base) ; les références protégées (HEALTH PLATFORM) sont refusées.

## D-057 · Le périmètre vendu est protégé
Le cahier est lié à l'empreinte du devis accepté et ne contient que les services vendus ; une fonctionnalité hors périmètre interdit la validation. L'agent ne conclut jamais « inclus » : il reconnaît le
clairement hors périmètre et le transmet au Sales Manager (note sans prix) ; seul un humain, citant la ligne du devis, classe « dans le périmètre ». Un avenant passe par un nouveau devis, puis un nouveau dossier de transfert.

## D-058 · Le silence du client n'est jamais une validation
Une validation est une décision explicite, attribuée à une personne nommée, avec canal, preuve, date et version exacte, enregistrée par un humain, en ajout seul. Pas de validation tacite ni par délai.

## D-059 · Aucune information client n'est inventée
Quatre statuts (vérifié, à vérifier, manquant, non applicable avec motif) ; une information reçue exige une source ; seul un humain la vérifie ; modifier une information vérifiée la remet « à vérifier ».
Seul ce qu'exige le projet vendu est obligatoire. Documents : types et taille contrôlés, immuables, jamais interprétés, isolés par projet.

## D-060 · Les tests sont consignés, pas exécutés sur un site réel
Liste de 15 contrôles ; les contrôles de protection (secrets, données de démonstration, HTTPS) sont toujours bloquants ; l'agent ne consigne que des résultats automatiques sur des artefacts fournis ;
un rapport figé est immuable. L'exécution sur un site déployé viendra avec l'activation de l'infrastructure.

## D-061 · La réalisation est terminée avant les tests
Passer en « Tests » exige un plan, aucune tâche bloquée et toutes les tâches de réalisation (préparation à contenus) terminées ou annulées ; les tâches de tests, validation, corrections et livraison viennent après.

## D-062 · L'orchestrateur coordonne, il n'exécute pas
Le centre de contrôle n'est pas un agent (absent du registre, sans contrat ni zone). Il ne contacte personne, ne confirme aucun paiement, ne crée aucune infrastructure et n'appelle aucun runner : seuls les runners
existants exécutent. `provision` est interdite à toutes les couches (TypeScript, `CHECK`, politiques SQL). Un agent de préparation n'est jamais transformé en exécutant externe.

## D-063 · Une seule file : les demandes passent par `enqueue_job`
`agency.jobs` reste la file unique. `cmd_dispatches` est une table de demandes (priorité, dépendance, motif) que seul l'orchestrateur transmet à `agency.enqueue_job`, avec la clé d'idempotence du contrat.
Conséquence assumée : la priorité ordonne le dépôt, pas la réclamation (les runners restent FIFO). Alternative écartée : modifier `claim_job` (changerait le comportement des dix phases précédentes).

## D-064 · Dépendances dérivées des contrats, relais humains étiquetés
Les liens automatiques viennent des `produces`/`consumes` des agents (audit, research, build_demo, publish_demo) ; une chaîne cassée est réparée avec la clé exacte de l'agent (aucun doublon). Les relais vers
Outreach, Sales Manager et Onboarding sont humains, affichés comme tels, jamais déclenchés automatiquement.

## D-065 · Un incident n'est jamais masqué ni résolu par le système
Le système ne peut que créer un incident, compter ses occurrences et augmenter sa gravité. Prise en compte, assignation, résolution (note ≥ 5 caractères) et réouverture sont humaines. Une récidive après
résolution ouvre un nouvel incident. Journal en ajout seul, aucune suppression. Un succès ultérieur n'efface rien.

## D-066 · États opérationnel et de santé distincts
« Opérationnel » (en cours, en attente, disponible, non branché) décrit l'activité ; « santé » (sain, dégradé, en échec, inconnu) décrit la fiabilité mesurée (fenêtre 24 h, échantillon minimal de 3). Un agent peut
être occupé et en échec, ou disponible et sain. Sans assez de mesures : « inconnu », jamais « sain » par défaut.

## D-067 · Validations dérivées, liées à la version exacte
La file des validations est recalculée depuis les modules (pas de copie stockée). Chaque décision enregistre l'empreinte vue ; si l'objet change, la décision reste en historique marquée « plus valide » et l'objet
revient dans la file. La décision s'exécute dans le module d'origine avec ses règles ; paiements, livraison et partage ne se décident pas ici.

## D-068 · Finance : paiements confirmés uniquement, par devise
Les indicateurs financiers lisent exclusivement `sales_payments` confirmés, par devise, réservés au droit `finance.view`. Aucune statistique fictive en production : une valeur vide s'affiche 0 ; les données
fictives ne vivent que dans `npm run demo:command-center` (base isolée).

## D-069 · Rôles prêts, authentification absente (limite déclarée)
Six rôles, 21 droits, matrice en SQL (source de vérité) et en TypeScript (test d'égalité). L'identité reste celle **déclarée** dans la base : ce n'est pas une authentification. Le système n'est pas sécurisé pour
un usage public tant qu'elle n'existe pas ; l'interface le rappelle. Le premier humain déclaré est super administrateur seulement si la table est vide ; le dernier super administrateur est protégé.

## D-070 · Suspension et annulation sans perte de trace
Suspendre = rendre la tâche non réclamable (`available_at = 'infinity'`, ligne `cmd_job_holds`) ; annuler n'est permis que pour `queued`, `failed`, `needs_human`. Une tâche en cours n'est jamais interrompue. Les
tentatives (`cmd_job_runs`) et événements sont en ajout seul ; rien n'est supprimé.

## D-071 · `AGENCY_DEV_DB_DIR` isole les démonstrations et les tests navigateur
La base de développement s'ouvre par défaut dans `.data/dev-db` ; la variable `AGENCY_DEV_DB_DIR` la redirige (jamais lue en production, qui reste refusée). Les tests navigateur et les démonstrations sur données
fictives n'ouvrent ainsi jamais `.data/`.

## D-072 · Accès à PostgreSQL réel par un rôle de connexion minimal (`app_web`)
En production l'interface se connecte avec `app_web` (LOGIN, NOINHERIT), membre de `app_prospecting` et `app_admin` **seulement** : jamais `app_production`. Chaque requête s'exécute dans une transaction
`begin; set local role <rôle>; select set_config('app.admin_user_id', …, true); … commit` : compatible avec le pooler Supabase en mode transaction (port 6543), sans état de session qui fuit d'une requête à l'autre.
`app_web` n'a aucun droit direct sur les tables. Le TLS est vérifié (CA optionnelle `DATABASE_SSL_CA`) ; désactivable uniquement vers localhost.

## D-073 · `getAppDb()` : un seul point d'entrée, PGlite jamais en production
Développement et tests : PGlite (`getDevDb`), inchangé. Production (`NODE_ENV=production`, y compris les déploiements Preview de Vercel) : `pg`, refusé sans `DATABASE_URL` et sans `APP_ADMIN_USER_ID`.
`getDevDb` reste refusé en production. Les scripts de recette peuvent viser une base **locale** (`AGENCY_RECETTE_DATABASE_URL`, hôte localhost uniquement).

## D-074 · Protection d'accès temporaire, fermée par défaut, en deux couches
`src/proxy.ts` exige HTTP Basic sur TOUTES les requêtes (pages, actions serveur, routes, téléchargements) ; sans `APP_ACCESS_USER`/`APP_ACCESS_PASSWORD` (≥ 20 caractères) la production répond 503. Le proxy injecte un
jeton dérivé dans un en-tête interne que `getAppDb()` revérifie : un oubli côté proxy ne donne jamais accès aux données. Ce n'est PAS une authentification d'utilisateurs (D-069 reste vrai) : un secret partagé, à
remplacer avant tout usage public. Cacher un bouton n'est pas une protection : le refus est côté serveur.

## D-075 · Fichiers générés en base (migration 16), pas sur disque
Le disque de Vercel est en lecture seule et éphémère. Les démonstrations et captures d'écran sont stockées dans `agency.file_objects` (bytea, RLS, ≤ 20 Mo par objet, chemins validés par liste fermée) via `PgDemoStore` et
`PgScreenshotStore`. `createStores()` choisit le backend : production → PostgreSQL ; hors production → disque comme avant ; des dossiers explicites forcent le disque (isolation des démonstrations). Le ZIP du Publisher est
reconstruit depuis ces fichiers ; les documents commerciaux et d'onboarding étaient déjà en base ; le devis PDF est du JavaScript pur.

## D-076 · Chromium n'existe pas dans les fonctions Vercel : worker externe sur la MÊME file
Auditor (rendu navigateur) et Builder (validation mobile/tablette/ordinateur) exigent Chromium. Sur Vercel : `AUDITOR_BROWSER_ENABLED=false`, `BUILDER_BROWSER_ENABLED=false`. Aucune fonctionnalité n'est supprimée :
le Builder génère le site mais NE le déclare PAS validé sans navigateur (la tâche reste en file, avec son motif). `scripts/worker.ts` (`npm run agent:worker`) tourne sur une machine avec Chromium, se connecte avec `app_web`,
agit sous `app_prospecting` et réclame les mêmes tâches par `agency.claim_job`. `agency.jobs` reste l'unique file.

## D-077 · Migrations distantes : identité vérifiée, confirmation explicite, base neuve seulement
`scripts/db-remote.ts` refuse toute cible sans `--project-ref` égal à la référence de la chaîne, sans `--confirm I-CONFIRM-<ref>`, ou dont la référence figure dans `FORBIDDEN_PROJECT_REFS` (HEALTH PLATFORM). Il refuse
une base qui n'est pas neuve (schémas ou tables `public` étrangers). Les migrations s'exécutent par l'humain, depuis sa machine ; aucun secret ne transite par la conversation, GitHub ou le dépôt.

## D-078 · Traitement planifié gratuit : pg_cron Supabase → route Vercel (sans carte, sans poste personnel)
Contraintes : gratuit, aucune coordonnée bancaire, aucune dépendance à un appareil personnel, rien sur `main`. Le planificateur est `pg_cron` + `pg_net` de Supabase, qui appelle toutes les 5 minutes `POST /api/worker/tick` sur Vercel : même application, même garde HTTP Basic, mêmes agents, même rôle (`app_prospecting`), même file `agency.jobs` (`src/runners/tick.ts`). Écartés : GitHub Actions (planification liée à `main`, secret dans GitHub), Oracle Always Free (carte, reprise des instances inactives), Hugging Face Spaces (sorties limitées aux ports 80/443/8080 : PostgreSQL inaccessible), offres gratuites exigeant une carte. Chromium sur Vercel suppose `@sparticuz/chromium` (dépendance à approuver) ; sans lui l'Auditor n'effectue pas de rendu et le Builder produit des versions « partielles ». Le conteneur Docker (`Dockerfile.worker`, `deploy/worker/`) reste disponible si un hébergeur gratuit sans carte devient accessible. Réserve : l'offre Hobby de Vercel est non commerciale.
