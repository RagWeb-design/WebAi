# Analyse du schéma proposé dans `docs/WORKSPACE.md` (§ 6)

Statut : **analyse seule. Aucune migration n'a été écrite dans `supabase/migrations`, aucune n'a été exécutée** (ni locale, ni distante). Base de référence : migrations 001 à 017.

## 0. Synthèse

| Table proposée | Utilité réelle | Urgence | Verdict |
|---|---|---|---|
| `assistant_runs` | Idempotence **atomique** des demandes + suivi | Haute | **À faire en premier** |
| `email_campaigns` | Activation explicite d'une campagne e-mail | Moyenne (utile seulement quand un fournisseur d'envoi existe) | Reporter jusqu'au choix du fournisseur |
| `email_campaign_recipients` | Plan d'envoi, statut par destinataire | Moyenne (idem) | Idem, avec `email_campaigns` |
| `contact_events` | Historique unifié des contacts | Faible (les événements `agency.events` + `outreach_*` couvrent WhatsApp aujourd'hui) | Reporter ; possiblement inutile |
| `assistant_conversations` + `assistant_messages` | Historique partagé entre appareils | Faible (confort ; l'historique local fonctionne) | Reporter |
| `geo_preferences` | Mémoriser la zone par utilisateur | Très faible | **Ne pas créer** (une seule personne administre aujourd'hui) |

Recommandation : **phase 1 = `assistant_runs` seule** (petite, utile, sans risque pour les données existantes) ; **phase 2 = e-mail** (2 tables) quand le fournisseur est choisi ; le reste plus tard ou jamais.

## 1. Constats sur le schéma proposé (corrections à intégrer)

1. **Identité de l'utilisateur** **[vérifié]** : l'application n'a qu'un administrateur configuré (`APP_ADMIN_USER_ID`, déclaré dans `agency.admins`) ; `agency.is_admin()` exige le rôle `app_admin` **et** cet identifiant. Les actions de l'assistant s'exécutent aujourd'hui avec le rôle `app_prospecting`, **qui n'a pas d'identité humaine**. Conséquence : une clé `user_id not null references agency.admins` ne peut pas être alimentée par le chemin actuel de l'orchestrateur. Corrections : `user_id` **nullable** (ou supprimé) sur `assistant_runs` ; pour conversations/messages, écriture par `app_admin` (identité connue).
2. **Idempotence actuelle non atomique** **[vérifié dans le code]** : l'orchestrateur lit `assistant.run_finished` puis écrit `assistant.run_started` ; deux soumissions simultanées du même `requestId` peuvent toutes deux passer le contrôle. Le risque est atténué par la clé d'idempotence des tâches `agency.jobs`, mais pas supprimé. Une clé primaire `request_id` rend le contrôle **atomique** (`insert … on conflict do nothing`).
3. **Droits `delete`** : le style existant n'accorde `delete` qu'à `app_admin` sur certaines tables ; ne pas en accorder à `app_prospecting`.
4. **Types de colonnes** : `char(2)` pour un code pays est cohérent avec `businesses.country_code` ; privilégier `text` + `check` pour les énumérations (style existant).
5. **Index manquants dans la proposition** : clés étrangères non indexées (`email_campaign_recipients.business_id`, `assistant_messages.conversation_id`, `contact_events.business_id`).
6. **`contact_events.business_id`** sans clé étrangère dans la proposition : à ajouter (`references agency.businesses(id) on delete cascade`).

## 2. Table par table

Style de politiques **[vérifié]** (migrations 007 et 012) : RLS activée ; `app_admin` : `admin_all` (`using/with check (agency.is_admin())`) ; `app_prospecting` : `prospecting_select using (true)` puis insertions/mises à jour **bornées par des conditions sur le statut** ; aucun accès pour `anon`/`authenticated`/`service_role`.

### 2.1 `assistant_runs` : phase 1 (recommandée)

- **Utilité** : garantit qu'une demande (`request_id`) n'est exécutée qu'une fois, conserve le plan et la réponse pour les rechargements, relie les tâches créées.
- **Colonnes** : `request_id uuid pk` ; `conversation_id uuid null` (inutile en phase 1 : à omettre) ; `user_id uuid null` ; `text text not null` (tronqué à 300 comme aujourd'hui) ; `plan jsonb not null` ; `status text not null check in ('running','done','partial','failed')` ; `reply jsonb` ; `job_ids uuid[] not null default '{}'` ; `created_at timestamptz default now()` ; `finished_at timestamptz` ; `check (finished_at is null or finished_at >= created_at)`.
- **Relations** : `user_id → agency.admins(user_id)` (nullable). Les `job_ids` sont des références logiques (tableau, pas de clé étrangère) : documenter.
- **RLS** : `admin_all` pour `app_admin` ; `app_prospecting` : `select using (true)`, `insert with check (status = 'running')`, `update using (status = 'running') with check (status in ('running','done','partial','failed'))` (une fois terminé, plus modifiable). Pas de `delete`.
- **Risques** : faible. Table neuve, aucune donnée existante touchée. Contenu : le texte de la demande peut contenir des noms de prospects (donnée interne, même niveau de sensibilité que `agency.events`). `reply` peut être volumineux : borner la taille côté application. Garder en parallèle l'écriture des événements `assistant.run_*` (compatibilité) jusqu'à validation.
- **Changement de code associé** : remplacer le contrôle par événements par `insert … on conflict (request_id) do nothing returning`.

### 2.2 `email_campaigns` : phase 2

- **Utilité** : une campagne e-mail n'existe qu'avec une **activation explicite** par un humain (`activated_by`, `activated_at`), plafonds et pause.
- **Colonnes** : `id uuid pk` ; `name text not null` ; `zone text not null check (…)` ; `status text not null default 'draft' check in ('draft','ready','active','paused','completed','cancelled')` ; `daily_limit int default 40 check between 1 and 500` ; `max_per_domain_per_day int default 2 check between 1 and 10` ; `activated_by uuid references agency.admins` ; `activated_at` ; `created_at` ; `check ((status = 'active') = false or (activated_by is not null and activated_at is not null))`.
- **Relations** : `activated_by → admins` ; référencée par les destinataires.
- **RLS** : `admin_all` ; `app_prospecting` : `select` et `insert with check (status = 'draft')` seulement. **Seul `app_admin` peut passer à `active`** (l'activation est un acte humain, comme la validation Outreach).
- **Risques** : **moyen**. C'est la table qui déclenche des envois réels : le garde-fou doit être **dans la base** (contrainte + politique), pas seulement dans l'interface. Ne pas la créer tant qu'aucun fournisseur n'est choisi.

### 2.3 `email_campaign_recipients` : phase 2

- **Utilité** : plan d'envoi (jour prévu, message lié) et statut par destinataire (envoyé, rebond, réponse, désabonné).
- **Colonnes** : `campaign_id`, `business_id`, `message_id references outreach_messages(id)`, `planned_day int check (>= 0)`, `status text check in ('planned','sent','failed','bounced','replied','unsubscribed','skipped')`, `sent_at`, `provider_message_id text`, `error text`, `primary key (campaign_id, business_id)`.
- **Relations** : `campaign_id → email_campaigns on delete cascade` ; `business_id → businesses on delete cascade` ; `message_id → outreach_messages`. Index sur `business_id` et `(status, planned_day)`.
- **RLS** : `admin_all` ; `app_prospecting` : `select`, `insert with check (status = 'planned')`, **pas de mise à jour vers `sent`** (l'envoi passe par l'action humaine/`app_admin`).
- **Risques** : **moyen**. Doublons d'envoi (clé primaire composite + clé d'idempotence côté fournisseur) ; respect de `agency.suppression_list` au moment de l'envoi (pas seulement à la planification) ; cascade : supprimer une entreprise supprime son historique d'envoi : préférer `on delete restrict` si l'historique légal doit être conservé (**décision à prendre**).

### 2.4 `contact_events` : reporter

- **Utilité** : journal unifié des contacts tous canaux. **Déjà largement couvert** : WhatsApp = `agency.events` (`assistant.whatsapp_opened`) + `outreach_messages/outreach_audit` ; le journal `agency.events` est déjà append-only. Une nouvelle table duplique ce journal.
- **Recommandation** : ne pas la créer. Si l'e-mail a besoin d'événements de livraison (rebonds, plaintes), les enregistrer dans `email_campaign_recipients` + `agency.events`.
- **Risques si créée** : double source de vérité, divergence entre statuts.

### 2.5 `assistant_conversations` + `assistant_messages` : reporter

- **Utilité** : historique partagé entre appareils. Aujourd'hui : `localStorage` du navigateur (par appareil), fonctionnel.
- **Colonnes** : voir `WORKSPACE.md` ; ajouter `check (length(body) <= 20000)`, index `(conversation_id, created_at)`.
- **RLS** : écriture par `app_admin` uniquement (identité humaine) ; aucun accès `app_prospecting`.
- **Risques** : **données personnelles potentielles** dans les messages (noms de prospects, numéros collés par l'utilisateur) : durée de conservation à fixer, suppression à prévoir ; volume non borné sans purge.

### 2.6 `geo_preferences` : ne pas créer

Un seul administrateur ; la zone se choisit dans l'interface. Coût (table, politiques, tests) supérieur au bénéfice.

## 3. Risques transverses

| Risque | Mesure |
|---|---|
| Migration sur la base **distante** partagée | Présenter le SQL final, exécuter d'abord en local (PGlite : les tests de migrations existent), puis distant **seulement après autorisation explicite**, un fichier à la fois, arrêt au premier échec |
| RLS affaiblie par erreur | Tests dédiés (comme `tests/db-guards.test.ts`) : chaque rôle essaie ce qu'il n'a pas le droit de faire |
| Fonctions `security definer` / `search_path` | Respecter la migration 017 (durcissement des fonctions) |
| Irréversibilité | Migrations **additives uniquement** (nouvelles tables), aucun `alter` destructif ; retour arrière = `drop table` des tables neuves |
| Rôle utilisé par l'assistant | Décider : écriture des exécutions par `app_prospecting` (bornée) ; conversations par `app_admin` |
| Pas de suivi de version distant des migrations | Vérifier l'état avec `list_migrations` avant d'appliquer |

## 4. `assistant_runs` : SQL préparé en local (autorisation reçue)

Autorisation : préparation et examen **locaux** uniquement. **Aucune exécution distante, aucune migration, aucune modification Supabase.**

- Fichier : `supabase/proposed/20261201000018_assistant_runs.sql`. Il est volontairement **hors de `supabase/migrations`** : aucun outil de migration (locale ou distante) ne le voit tant qu'il n'est pas déplacé après votre feu vert.
- Tests : `tests/assistant-runs-proposal.test.ts` (base locale PGlite, 7 tests) : idempotence atomique (`on conflict do nothing` : un seul gagnant), cycle de vie borné pour `app_prospecting` (colonnes modifiables limitées à `status, reply, job_ids, finished_at`, exécution terminée non rouvrable, pas de `user_id`, pas de `delete`), contraintes (texte ≤ 300, terminée ⇔ date de fin, réponse ≤ 256 Kio), `app_admin` seulement avec identité humaine, refus par défaut pour `anon`/`authenticated`/`service_role`, additif sans `drop`/`delete`.
- Architecture retenue :
  - `request_id` en clé primaire = verrou d'idempotence. Flux de l'orchestrateur (**non câblé** : le code ne change pas tant que la table n'existe pas à distance) : `insert … on conflict do nothing returning` → si une ligne est créée, la demande est exécutée puis la ligne est terminée (`status`, `reply`, `job_ids`, `finished_at`) ; sinon, on lit la ligne : `done/partial/failed` → rejouer `reply` ; `running` récent → « déjà en cours » ; `running` ancien (plantage) → la marquer `failed`, l'utilisateur relance avec un nouvel identifiant.
  - `user_id` nul pour les exécutions de l'orchestrateur : cohérent avec le fait que `app_prospecting` n'a pas d'identité humaine (constat § 1).
  - Les événements `assistant.run_*` restent écrits en parallèle (compatibilité, historique).
  - `job_ids` est un tableau de références logiques vers `agency.jobs` (pas de clé étrangère : documenté).
- Écarts volontaires avec la proposition de `WORKSPACE.md` : pas de `conversation_id` (conversations reportées), `user_id` nullable, colonne `text`/`zone` ajoutées (traçabilité), contraintes d'intégrité de cycle de vie, index partiel sur les exécutions en cours.
- Risques résiduels : faible (table neuve). Une exécution `running` jamais terminée reste visible tant qu'elle n'est pas marquée `failed` : prévoir ce nettoyage côté application. Après autorisation, la mise en service sera : (1) déplacer le fichier dans `supabase/migrations`, (2) relancer les tests de migrations, (3) présenter le SQL final, (4) appliquer à distance seulement sur votre ordre exprès, un fichier à la fois.

## 5. Décision demandée

Valider l'architecture d'`assistant_runs` ci-dessus. L'application distante et le câblage du code restent à autoriser séparément.

