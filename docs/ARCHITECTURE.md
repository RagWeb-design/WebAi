# Architecture

Résumé de l'architecture validée. Le code fait foi : `src/core/status.ts`, `src/agents/*/definition.ts`,
`src/runners/*`.

## Principes

1. **L'orchestrateur n'est pas un LLM.** C'est du code déterministe qui lit une file de tâches en base.
   Claude n'intervient que pour juger, rédiger ou concevoir, à l'intérieur des agents.
2. **La base est le seul canal de communication.** Un agent lit une tâche, écrit son résultat et met en file
   la suivante. Chaque tâche porte une clé d'idempotence : une étape terminée n'est jamais rejouée.
3. **Aucun envoi commercial sans validation humaine.** L'agent Outreach est en A1.
4. **Aucun fait sans source.** Le Builder ne lit que des faits vérifiés.

## Les huit agents

| # | Agent | Zone | Autonomie | Étape traitée → suivante |
|---|---|---|---|---|
| 1 | Prospector | prospection | A3 | `discover` → `audit` |
| 2 | Website Auditor | prospection | A3 | `audit` → `research` |
| 3 | Business Research | prospection | A2 | `research` → `build_demo` |
| 4 | Website Builder | prospection, préparation | A2 | `build_demo` → `publish_demo` |
| 5 | Demo Publisher | prospection | A3 | `publish_demo`, `purge_demo` → `draft_outreach` |
| 6 | Outreach | prospection | A1 | `draft_outreach` (validation humaine) |
| 7 | Sales Manager | prospection | A1 | `follow_up` (prépare ; les actes engageants sont humains) |
| 8 | Client Onboarding & Deployment | préparation (`prepare_package`), production (`provision`, non activée) | A1 | `prepare_package` (prépare ; les actes engageants sont humains) ; `provision` inchangée |

Autonomie : A1 propose et l'humain valide, A2 agit et l'humain contrôle, A3 autonome dans des plafonds.

## Zones d'autorisation

| Zone | Quand | Exécuteur | Étapes réclamées | Secrets |
|---|---|---|---|---|
| Prospection (P1) | Planificateur quotidien | Runner A | `discover` … `purge_demo` | Base partagée, API Places |
| Préparation (P2) | Statut `accepted` | Runner A | `prepare_package` | Aucun identifiant d'infrastructure |
| Production (P3) | Statut `deposit_confirmed` | Runner B, séparé | `provision` | Accès temporaires par client |

Garanties vérifiées par les tests (`tests/env-guard`, `tests/boundaries`, `tests/payment-barrier`, `tests/jobs`) :

- Le runner A refuse de démarrer si une clé d'infrastructure est présente dans son environnement.
- Le runner A ne réclame jamais l'étape `provision`.
- Seul `src/runners/production.ts` peut importer `src/production/`.
- `assertMayProvision` refuse toute création sous 50 % du prix, et toute mise en ligne sous 100 %.
- Aucun agent ne peut confirmer un acompte, un solde ou une acceptation (`HUMAN_ONLY`).

## Statuts d'un prospect

```
detected → analyzed → demo_created → proposal_presented → interested → accepted → package_ready
→ deposit_confirmed → client_accounts_ready → domain_purchased → vercel_ready → supabase_ready
→ staging_deployed → staging_validated → balance_confirmed → live → delivered
latéraux : refused, demo_expired, dormant, excluded, errored, suspended, maintenance
```

Les statuts à partir de `client_accounts_ready` supposent un acompte confirmé. Une reprise après erreur
revient uniquement au statut précédent : on ne contourne pas une barrière en passant par `errored`.

## Propriété des infrastructures

Le client est propriétaire de son domaine, de son compte Vercel et de son projet Supabase (créé seulement si
ses fonctionnalités l'exigent : réservations, commandes, catalogue éditable, espace utilisateur). L'agence
est invitée avec un accès temporaire à portée limitée, retiré à la livraison. Les démonstrations utilisent
une infrastructure mutualisée et expirent automatiquement.

## Client Onboarding (phase 10)

Le dossier de transfert validé (`onboarding-handoff/1.0`) ouvre un **projet client** (`onb_projects`, 17 tables `onb_*`, migration 14 locale) à condition que le devis soit accepté et que l'acompte
d'au moins 50 % soit **confirmé par un humain** : conditions écrites en SQL (`onb_entry_problems`) et reprises en TypeScript, revérifiées à chaque étape. Le cycle de vie (accueil, collecte, cahier validé,
développement, tests, validation client, lancement, livraison) est contrôlé par la base ; l'agent prépare, un humain valide. Les configurations d'infrastructure sont des **contrats** (comptes du client,
aucun secret, passerelle désactivée) : rien n'est créé ni déployé. Voir `docs/CLIENT-ONBOARDING.md`.

## Agency Command Center (phase 11)

Couche de **supervision et de coordination** au-dessus des huit agents (`src/agents/agency-orchestrator/`, interface `/command-center`, 12 tables `cmd_*`, migration 15 locale). L'orchestrateur n'est pas un
agent : il ne figure pas dans le registre, n'exécute rien, n'envoie rien. Il garde **une seule file** (`agency.jobs`) : ses demandes (`cmd_dispatches`) ne passent que par `agency.enqueue_job`. Les dépendances
automatiques sont dérivées des contrats d'agents ; les relais humains (publication → message, réponse → opportunité, devis accepté → projet) restent humains. Les validations sont une file **dérivée** des
modules, liées à la version exacte vue ; les finances ne lisent que les paiements confirmés. Rôles à droits précis (base = source de vérité), identité **déclarée, non authentifiée**. Voir `docs/AGENCY-COMMAND-CENTER.md`.

## Déploiement Vercel
Interface Next.js sur Vercel (fonctions Node, `maxDuration` 300 s sur les pages qui traitent des tâches), base PostgreSQL dans un projet Supabase dédié, file unique `agency.jobs`. Accès aux données par `getAppDb()`
(rôle `app_web`, `SET LOCAL ROLE` par transaction), protégé par `src/proxy.ts`. Fichiers générés dans `agency.file_objects`. Chromium absent de Vercel : worker externe (`npm run agent:worker`) sur la même file.
Voir `docs/DEPLOYMENT-VERCEL.md`, D-072 à D-077.
