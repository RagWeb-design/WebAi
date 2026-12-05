# Workspace WebAI : assistant, zones géographiques, WhatsApp manuel et e-mail

Statut : interface, assistant et mode WhatsApp livrés et testés ; campagnes e-mail **préparées mais non envoyées** (blocages et schéma proposé ci-dessous, **aucune migration exécutée**).

## 1. Architecture en couches

| Couche | Rôle | Code |
|---|---|---|
| Présentation | coque claire (barre latérale, rail, mobile), pages, composants | `src/components/shell`, `src/components/ui`, `src/app/assistant`, `src/app/outreach/whatsapp` |
| Conversationnelle | saisie, historique local, rendu des résultats, confirmations | `src/app/assistant/chat.tsx`, `store.ts`, `results.tsx` |
| Orchestration | comprend la demande, classe les actions, lance les tâches, suit et rend compte | `src/workspace/intents.ts`, `policy.ts`, `orchestrator.ts` |
| Métier (inchangée) | agents Prospector, Research, Auditor, Builder, Outreach, Ventes | `src/agents/**` |
| Données (inchangée) | Supabase, file `agency.jobs`, journal `agency.events` | `supabase/migrations` |

L'orchestrateur **réutilise** la file de tâches existante (`agency.enqueue_job` puis `processNextJob`), les mêmes agents (`buildProspectingHandlers`) et le même rôle (`app_prospecting`) que les boutons des modules. Il ne contient aucune règle métier propre. Les modules restent utilisables à la main.

## 2. Assistant

- **Interprétation déterministe, à base de règles** (français). Aucun modèle de langage n'est branché (pas de clé, pas de service payant). Une demande non comprise est déclarée non comprise ; rien n'est lancé dans le doute. L'interface `Interpreter` (`intents.ts`) permet de brancher plus tard un modèle ou une transcription vocale sans toucher à l'orchestrateur.
- **Exemples pris en charge** : rechercher des entreprises (secteur, ville, pays), analyser les nouveaux prospects, préparer les messages WhatsApp des N meilleurs prospects, préparer une campagne e-mail, résultats de campagnes, créer un site pour un prospect, ventes, prospects, tâches, agents. Les demandes enchaînées (« trouve…, analyse… et prépare… ») deviennent un plan séquentiel : la 2ᵉ étape travaille sur les entreprises de la 1ʳᵉ, et un échec bloque les suivantes.
- **Classes d'actions** (`policy.ts`) : lecture, préparation, exécution, action sensible. Seules les actions sensibles exigent une confirmation explicite (envoi d'une campagne ; recherche sur une source payante, car facturée). Aucune confirmation pour les petites opérations internes.
- **Suivi et idempotence** : chaque demande a un `requestId`. Les tâches créées sont de vraies tâches `agency.jobs` (identifiants affichés). `assistant.run_started` / `assistant.run_finished` sont journalisés dans `agency.events`. Le même `requestId` n'est **jamais** rejoué : le résultat enregistré est renvoyé (double clic, rechargement).
- **Honnêteté** : l'assistant n'affirme jamais une opération non exécutée. La source de recherche actuelle est `fixture` (**données de test fictives**) : il l'annonce à chaque recherche. Le suivi des ventes ne distingue pas encore les mois : il le dit.
- **Historique des conversations** : stocké dans le navigateur (`localStorage`), propre à l'appareil, supprimable avec confirmation. Pas de pièces jointes (aucun stockage ni analyse prévu). Commande vocale : architecture prévue (champ de saisie indépendant de la source de texte), non implémentée.

## 3. Zones géographiques et canal

- Zones : Afrique, Europe, Amérique du Nord (avec centrale et Caraïbes), Amérique du Sud, Asie, Océanie, toutes les zones ; pays par zone (`src/workspace/zones.ts`, 54 pays d'Afrique).
- **Règle** : la zone d'une entreprise se déduit de son **code pays enregistré**, jamais de sa langue, de son nom ou de son numéro. Pays absent ou inconnu : « à qualifier », aucun canal supposé. **Afrique → WhatsApp manuel. Autres zones → e-mail.** Une campagne multi-zones est scindée entreprise par entreprise (`splitByChannel`).
- Limite connue : `businesses.country_code` vaut `GN` par défaut en base ; une fiche créée sans pays explicite est donc classée en Afrique.
- Limite de recherche : Prospector cherche **par ville** (et accepte un code pays). Une zone seule ne suffit pas : l'assistant demande le pays et la ville.

## 4. Mode Afrique : WhatsApp manuel (livré)

Page `/outreach/whatsapp`. Pour chaque entreprise : message préparé par l'agent Outreach (mêmes règles : contactabilité, opposition, contenu vérifié), bouton **« Contacter sur WhatsApp »** = vrai lien `https://wa.me/<chiffres>?text=…` (nouvel onglet). Le numéro est normalisé au format international et vérifié ; sans numéro valide ou sans message, aucun lien.
**WebAI n'envoie rien.** L'ouverture du lien est journalisée (`assistant.whatsapp_opened`). « J'ai envoyé le message » est une **déclaration humaine** (validation puis « envoyé manuellement » via les règles d'Outreach).
Statuts (dérivés, jamais présumés) : message à préparer, préparé, WhatsApp ouvert, contacté manuellement, réponse reçue, sans réponse (déclaré envoyé depuis plus de 7 jours, sans réponse), à relancer. Un message qui contient encore des champs à compléter (`{{VOTRE_NOM}}`) n'ouvre pas WhatsApp : Outreach refuse de valider un message à trous. **À configurer** : `OUTREACH_SENDER_NAME` et `OUTREACH_AGENCY_NAME` (variables non secrètes).

## 5. Autres zones : e-mail (préparation livrée, envoi bloqué)

Livré (`src/workspace/email-plan.ts`) : vérification du format des adresses, doublons, exclusion des oppositions et de la zone Afrique, plafond quotidien (40 par défaut, borné à 500), au plus 2 messages par domaine destinataire et par jour, répartition sur plusieurs jours. L'assistant prépare les brouillons d'e-mail via Outreach.

**Bloqué, rien n'est simulé** :
1. **Aucun fournisseur d'envoi d'e-mails n'est connecté** (SMTP ou API). Il faut un compte, un domaine d'envoi authentifié (SPF, DKIM, DMARC) et une clé ; c'est un choix et peut-être un coût : à décider.
2. **Les campagnes ne peuvent pas être enregistrées** : activation explicite, historique, réponses, désabonnements exigent de nouvelles tables (ci-dessous).
3. Conformité à fixer avant tout envoi : base légale et information des destinataires, lien de désinscription dans chaque e-mail, prise en compte immédiate des oppositions (`agency.suppression_list` existe déjà).

## 6. Schéma proposé (NON exécuté : en attente d'autorisation)

Réutilise l'existant : `agency.admins` (identité), `agency.jobs`, `agency.events`, `agency.outreach_*`, `agency.suppression_list`. Chaque table aurait RLS activée et des droits limités aux rôles `app_prospecting` / `app_admin`, comme les tables actuelles.

```sql
-- préférence géographique par utilisateur déclaré
create table agency.geo_preferences (
  user_id uuid primary key references agency.admins(user_id) on delete cascade,
  zone text not null check (zone in ('africa','europe','north_america','south_america','asia','oceania','all')),
  country_code char(2),
  updated_at timestamptz not null default now()
);

-- conversations et messages de l'assistant (partagés entre appareils)
create table agency.assistant_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references agency.admins(user_id) on delete cascade,
  title text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table agency.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references agency.assistant_conversations(id) on delete cascade,
  role text not null check (role in ('user','assistant')), body text not null, reply jsonb,
  created_at timestamptz not null default now()
);

-- exécutions de l'assistant (aujourd'hui : événements assistant.run_*)
create table agency.assistant_runs (
  request_id uuid primary key, conversation_id uuid references agency.assistant_conversations(id) on delete set null,
  user_id uuid references agency.admins(user_id), plan jsonb not null, status text not null check (status in ('running','done','partial','failed')),
  reply jsonb, job_ids uuid[] not null default '{}', created_at timestamptz not null default now(), finished_at timestamptz
);

-- campagnes e-mail : activation explicite avant tout envoi
create table agency.email_campaigns (
  id uuid primary key default gen_random_uuid(), name text not null, zone text not null,
  status text not null default 'draft' check (status in ('draft','ready','active','paused','completed','cancelled')),
  daily_limit int not null default 40 check (daily_limit between 1 and 500), max_per_domain_per_day int not null default 2,
  activated_by uuid references agency.admins(user_id), activated_at timestamptz, created_at timestamptz not null default now()
);
create table agency.email_campaign_recipients (
  campaign_id uuid not null references agency.email_campaigns(id) on delete cascade,
  business_id uuid not null references agency.businesses(id) on delete cascade,
  message_id uuid references agency.outreach_messages(id), planned_day int not null,
  status text not null default 'planned' check (status in ('planned','sent','failed','bounced','replied','unsubscribed','skipped')),
  primary key (campaign_id, business_id)
);

-- historique des contacts, tous canaux (statuts WhatsApp et e-mail)
create table agency.contact_events (
  id bigint generated always as identity primary key, business_id uuid not null,
  channel text not null check (channel in ('whatsapp','email')),
  kind text not null check (kind in ('prepared','opened','declared_sent','sent','delivered','bounced','replied','unsubscribed')),
  at timestamptz not null default now(), data jsonb not null default '{}'::jsonb
);
```

## 7. Ce qui reste à faire

- Décision et autorisation : migration ci-dessus ; fournisseur d'envoi d'e-mails et domaine d'envoi.
- Source de données réelle pour Prospector (Google Places, payant) : sinon les recherches restent des données de test fictives.
- Interpréteur à modèle de langage (optionnel), commande vocale, pièces jointes.
- Ventes ventilées par mois ; résolution d'un prospect par nom dans toutes les demandes.
