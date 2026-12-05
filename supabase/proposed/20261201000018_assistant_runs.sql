-- PROPOSITION (NON APPLIQUÉE, ni en local de production ni sur Supabase) : migration 18, `agency.assistant_runs`.
--
-- Objet : rendre l'idempotence des demandes de l'assistant ATOMIQUE. Aujourd'hui le contrôle lit un événement `assistant.run_finished`
-- puis écrit `assistant.run_started` : deux soumissions simultanées du même requestId peuvent passer toutes les deux. Avec cette table,
-- `insert … on conflict (request_id) do nothing returning request_id` désigne un seul gagnant.
--
-- Additive uniquement : une table neuve, aucune ligne ni politique existante modifiée. Retour arrière : `drop table agency.assistant_runs;`.
-- Rôles : app_prospecting (orchestrateur) écrit des exécutions BORNÉES ; app_admin a tous les droits (via agency.is_admin()). Aucun delete.
-- Dépendances : schéma agency, agency.admins, agency.is_admin(), rôles app_prospecting / app_admin (migrations 1 et 7).

create table agency.assistant_runs (
  request_id  uuid primary key,                                          -- identifiant de la demande, fourni par l'interface
  user_id     uuid references agency.admins(user_id) on delete set null, -- NULL : exécution lancée par l'orchestrateur (rôle sans identité humaine)
  text        text not null check (length(text) <= 300),                 -- demande, tronquée comme dans le journal actuel
  zone        text,
  plan        jsonb not null default '[]'::jsonb,                        -- étapes prévues (types d'intentions)
  status      text not null default 'running' check (status in ('running', 'done', 'partial', 'failed')),
  reply       jsonb check (reply is null or octet_length(reply::text) <= 262144), -- réponse rejouée au rechargement (256 Kio au plus)
  job_ids     uuid[] not null default '{}',                              -- références LOGIQUES à agency.jobs (tableau : pas de clé étrangère)
  created_at  timestamptz not null default now(),
  finished_at timestamptz,
  check (finished_at is null or finished_at >= created_at),
  check ((status = 'running') = (finished_at is null))                   -- terminée si et seulement si une date de fin existe
);
create index assistant_runs_created_idx on agency.assistant_runs (created_at desc);
create index assistant_runs_running_idx on agency.assistant_runs (created_at) where status = 'running';

alter table agency.assistant_runs enable row level security;
revoke all on agency.assistant_runs from public;

-- app_admin : comme les autres tables (aucun delete).
grant select, insert, update on agency.assistant_runs to app_admin;
create policy admin_all on agency.assistant_runs for all to app_admin using (agency.is_admin()) with check (agency.is_admin());

-- app_prospecting : lire, ouvrir une exécution « running », la terminer. Jamais réécrire la demande ni le plan, jamais rouvrir une exécution terminée.
grant select on agency.assistant_runs to app_prospecting;
create policy prospecting_select on agency.assistant_runs for select to app_prospecting using (true);
grant insert on agency.assistant_runs to app_prospecting;
create policy prospecting_insert on agency.assistant_runs for insert to app_prospecting
  with check (status = 'running' and finished_at is null and reply is null and user_id is null);
grant update (status, reply, job_ids, finished_at) on agency.assistant_runs to app_prospecting;     -- colonnes limitées
create policy prospecting_update on agency.assistant_runs for update to app_prospecting
  using (status = 'running')
  with check (status in ('running', 'done', 'partial', 'failed'));
