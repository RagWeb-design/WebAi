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
