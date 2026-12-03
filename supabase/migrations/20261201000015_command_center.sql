-- Migration 15/15 : Agency Command Center (phase 11).
--
-- NE PAS APPLIQUER À DISTANCE : migration locale (PGlite / base de développement). Elle ne touche jamais le projet Supabase de HEALTH PLATFORM.
--
-- Le centre de contrôle LIT les tables existantes (prospects, audits, recherches, démonstrations, Outreach, Sales, Onboarding, tâches) : il ne les duplique pas.
-- La file de tâches reste `agency.jobs` : il n'existe PAS de seconde file. Ce qui est ajouté, et seulement parce que rien d'existant ne le porte :
--   * cmd_job_runs      : une ligne par TENTATIVE d'exécution (début, fin, issue, erreur) : durées et historique des erreurs, jamais supprimés.
--   * cmd_dispatches    : demandes de mise en file (priorité, dépendance, expiration) que l'orchestrateur transforme en tâches `agency.jobs` ; jamais lues par les runners.
--   * cmd_locks         : verrous à bail (un seul orchestrateur actif).
--   * cmd_incidents     : incidents (jamais fermés automatiquement, jamais supprimés) + journal en ajout seul.
--   * cmd_approval_decisions : décisions humaines liées à l'objet ET à sa version exacte, en ajout seul.
--   * cmd_members       : membres et rôles ; l'identité reste celle DÉCLARÉE dans agency.admins : ce n'est PAS une authentification.
--   * cmd_events, cmd_notifications : historique central en ajout seul, notifications internes.
-- Aucun paiement, aucun message, aucun compte, aucune infrastructure : ce module ne crée rien d'externe. La tâche `provision` ne peut jamais être demandée ici.
set local check_function_bodies = off;

-- ============================================================ Rôles et permissions ============================================================

create table agency.cmd_members (
  user_id      uuid primary key references agency.admins(user_id) on delete restrict,
  display_name text not null check (length(btrim(display_name)) between 2 and 120),
  role         text not null check (role in ('super_admin', 'admin', 'sales_manager', 'tech_manager', 'project_manager', 'observer')),
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create trigger cmd_members_touch before update on agency.cmd_members for each row execute function agency.touch_updated_at();

create table agency.cmd_role_permissions (
  role       text not null check (role in ('super_admin', 'admin', 'sales_manager', 'tech_manager', 'project_manager', 'observer')),
  permission text not null check (length(permission) > 0),
  primary key (role, permission)
);

-- Miroir de src/agents/agency-orchestrator/policies.ts : un test compare les deux jusqu'au dernier droit.
insert into agency.cmd_role_permissions (role, permission)
select r.role, p.permission
from (values
  ('super_admin', 'dashboard.view'), ('super_admin', 'agents.view'), ('super_admin', 'tasks.view'), ('super_admin', 'tasks.dispatch'), ('super_admin', 'tasks.control'),
  ('super_admin', 'approvals.view'), ('super_admin', 'approvals.decide.builder'), ('super_admin', 'approvals.decide.outreach'), ('super_admin', 'approvals.decide.sales'), ('super_admin', 'approvals.decide.onboarding'),
  ('super_admin', 'finance.view'), ('super_admin', 'finance.confirm'), ('super_admin', 'incidents.view'), ('super_admin', 'incidents.manage'), ('super_admin', 'projects.view'),
  ('super_admin', 'analytics.view'), ('super_admin', 'analytics.export'), ('super_admin', 'team.view'), ('super_admin', 'team.manage'), ('super_admin', 'search.use'), ('super_admin', 'notifications.view'),
  ('admin', 'dashboard.view'), ('admin', 'agents.view'), ('admin', 'tasks.view'), ('admin', 'tasks.dispatch'), ('admin', 'tasks.control'),
  ('admin', 'approvals.view'), ('admin', 'approvals.decide.builder'), ('admin', 'approvals.decide.outreach'), ('admin', 'approvals.decide.sales'), ('admin', 'approvals.decide.onboarding'),
  ('admin', 'finance.view'), ('admin', 'finance.confirm'), ('admin', 'incidents.view'), ('admin', 'incidents.manage'), ('admin', 'projects.view'),
  ('admin', 'analytics.view'), ('admin', 'analytics.export'), ('admin', 'team.view'), ('admin', 'search.use'), ('admin', 'notifications.view'),
  ('sales_manager', 'dashboard.view'), ('sales_manager', 'agents.view'), ('sales_manager', 'tasks.view'), ('sales_manager', 'approvals.view'),
  ('sales_manager', 'approvals.decide.outreach'), ('sales_manager', 'approvals.decide.sales'), ('sales_manager', 'finance.view'), ('sales_manager', 'finance.confirm'),
  ('sales_manager', 'incidents.view'), ('sales_manager', 'projects.view'), ('sales_manager', 'analytics.view'), ('sales_manager', 'analytics.export'), ('sales_manager', 'team.view'),
  ('sales_manager', 'search.use'), ('sales_manager', 'notifications.view'),
  ('tech_manager', 'dashboard.view'), ('tech_manager', 'agents.view'), ('tech_manager', 'tasks.view'), ('tech_manager', 'tasks.dispatch'), ('tech_manager', 'tasks.control'),
  ('tech_manager', 'approvals.view'), ('tech_manager', 'approvals.decide.builder'), ('tech_manager', 'incidents.view'), ('tech_manager', 'incidents.manage'), ('tech_manager', 'projects.view'),
  ('tech_manager', 'analytics.view'), ('tech_manager', 'team.view'), ('tech_manager', 'search.use'), ('tech_manager', 'notifications.view'),
  ('project_manager', 'dashboard.view'), ('project_manager', 'agents.view'), ('project_manager', 'tasks.view'), ('project_manager', 'approvals.view'), ('project_manager', 'approvals.decide.onboarding'),
  ('project_manager', 'incidents.view'), ('project_manager', 'projects.view'), ('project_manager', 'analytics.view'), ('project_manager', 'search.use'), ('project_manager', 'notifications.view'),
  ('observer', 'dashboard.view'), ('observer', 'agents.view'), ('observer', 'tasks.view'), ('observer', 'approvals.view'), ('observer', 'incidents.view'), ('observer', 'projects.view'),
  ('observer', 'analytics.view'), ('observer', 'search.use'), ('observer', 'notifications.view')
) as p(role, permission) cross join lateral (select p.role as role) r;

-- Rôle de l'humain connecté (NULL : inconnu, ou membre désactivé). L'identité est celle DÉCLARÉE dans agency.admins : ce n'est pas une authentification.
create function agency.cmd_member_role() returns text
language sql stable
as $$
  select m.role from agency.cmd_members m
   where agency.is_admin() and m.active and m.user_id = nullif(current_setting('app.admin_user_id', true), '')::uuid
$$;
create function agency.cmd_can(_permission text) returns boolean
language sql stable
as $$
  select exists (select 1 from agency.cmd_role_permissions p where p.role = agency.cmd_member_role() and p.permission = _permission)
$$;

create function agency.cmd_members_guard() returns trigger
language plpgsql
as $$
declare admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; supers integer;
begin
  if not agency.is_admin() then raise exception 'Seul un humain gère les membres.' using errcode = 'insufficient_privilege'; end if;
  if tg_op = 'INSERT' then
    -- Amorçage : le tout premier membre est l'humain déclaré qui s'inscrit lui-même comme super administrateur ; ensuite, droit « team.manage » exigé.
    if not exists (select 1 from agency.cmd_members) then
      if new.user_id is distinct from admin_id or new.role <> 'super_admin' then
        raise exception 'Amorçage : le premier membre est l''humain connecté, super administrateur.' using errcode = 'insufficient_privilege';
      end if;
      return new;
    end if;
  end if;
  if not agency.cmd_can('team.manage') then raise exception 'Droit « team.manage » requis pour gérer les membres.' using errcode = 'insufficient_privilege'; end if;
  if tg_op = 'UPDATE' and old.role = 'super_admin' and old.active and (new.role <> 'super_admin' or not new.active) then
    select count(*) into supers from agency.cmd_members where role = 'super_admin' and active and user_id <> old.user_id;
    if supers = 0 then raise exception 'Le dernier super administrateur actif ne peut être ni rétrogradé ni désactivé.' using errcode = 'check_violation'; end if;
  end if;
  if tg_op = 'UPDATE' and new.user_id is distinct from old.user_id then raise exception 'Le membre ne change pas d''identité.' using errcode = 'check_violation'; end if;
  return new;
end
$$;
create trigger cmd_members_guard before insert or update on agency.cmd_members for each row execute function agency.cmd_members_guard();

-- ============================================================ Historique central (ajout seul) ============================================================

create function agency.cmd_append_only() returns trigger
language plpgsql
as $$
begin
  raise exception 'Cet historique est en ajout seul.' using errcode = 'insufficient_privilege';
end
$$;

create table agency.cmd_events (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor       text not null,
  actor_kind  text not null check (actor_kind in ('human', 'orchestrator', 'system')),
  kind        text not null check (length(kind) between 1 and 80),
  entity      text not null check (length(entity) between 1 and 60),
  entity_id   text,
  business_id uuid,
  data        jsonb not null default '{}'::jsonb,
  dedupe_key  text check (dedupe_key is null or length(dedupe_key) between 1 and 300)
);
create unique index cmd_events_dedupe_idx on agency.cmd_events (dedupe_key) where dedupe_key is not null;
create index cmd_events_kind_idx on agency.cmd_events (kind, at desc);
create index cmd_events_entity_idx on agency.cmd_events (entity, entity_id);
create function agency.cmd_events_stamp() returns trigger
language plpgsql
as $$
begin
  new.actor_kind := case when agency.is_admin() then 'human' when current_user = 'app_prospecting' then 'orchestrator' else 'system' end;
  new.actor := agency.actor_name();
  new.at := now();
  return new;
end
$$;
create trigger cmd_events_stamp before insert on agency.cmd_events for each row execute function agency.cmd_events_stamp();
create trigger cmd_events_no_update before update or delete on agency.cmd_events for each row execute function agency.cmd_append_only();

create function agency.cmd_log(_kind text, _entity text, _entity_id text, _business uuid, _data jsonb, _dedupe text default null) returns void
language sql
as $$
  insert into agency.cmd_events (kind, entity, entity_id, business_id, data, dedupe_key, actor, actor_kind)
  values (_kind, _entity, _entity_id, _business, coalesce(_data, '{}'::jsonb), _dedupe, 'x', 'system')
  on conflict (dedupe_key) where dedupe_key is not null do nothing
$$;

-- ============================================================ Tentatives d'exécution (journal des tâches) ============================================================

create table agency.cmd_job_runs (
  id          uuid primary key default gen_random_uuid(),
  job_id      uuid not null,                                   -- identifiant opaque : sans clé étrangère, la trace survit à tout
  step        text not null,
  business_id uuid,
  attempt     integer not null check (attempt >= 1),
  worker      text,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  outcome     text check (outcome in ('done', 'retry', 'failed', 'needs_human', 'expired', 'cancelled')),
  error_class text check (error_class in ('transient', 'permanent', 'needs_human')),
  error       text check (error is null or length(error) <= 600),
  check ((finished_at is null) = (outcome is null)),
  check (finished_at is null or finished_at >= started_at)
);
create unique index cmd_job_runs_attempt_idx on agency.cmd_job_runs (job_id, attempt);
create index cmd_job_runs_step_idx on agency.cmd_job_runs (step, started_at desc);
create index cmd_job_runs_open_idx on agency.cmd_job_runs (job_id) where finished_at is null;
create index cmd_job_runs_business_idx on agency.cmd_job_runs (business_id) where business_id is not null;

create function agency.cmd_job_runs_guard() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then raise exception 'Les traces d''exécution ne sont jamais supprimées.' using errcode = 'insufficient_privilege'; end if;
  if old.finished_at is not null then raise exception 'Une tentative terminée est figée.' using errcode = 'insufficient_privilege'; end if;
  if new.job_id <> old.job_id or new.step <> old.step or new.attempt <> old.attempt or new.started_at <> old.started_at or new.worker is distinct from old.worker then
    raise exception 'Seule la fin de la tentative peut être consignée.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger cmd_job_runs_guard before update or delete on agency.cmd_job_runs for each row execute function agency.cmd_job_runs_guard();

-- Alimenté par la file existante : début de tentative quand la tâche est réclamée, fin quand elle quitte l'état « en cours ».
create function agency.cmd_track_job() returns trigger
language plpgsql
as $$
begin
  if new.status = 'running' and old.status is distinct from 'running' then
    insert into agency.cmd_job_runs (job_id, step, business_id, attempt, worker) values (new.id, new.step, new.business_id, new.attempts, new.locked_by)
      on conflict (job_id, attempt) do nothing;
  elsif old.status = 'running' and new.status is distinct from 'running' then
    update agency.cmd_job_runs
       set finished_at = greatest(now(), started_at),
           outcome = case when coalesce(new.last_error, '') like 'Bail expiré%' then 'expired'
                          when new.status = 'done' then 'done' when new.status = 'queued' then 'retry' when new.status = 'failed' then 'failed'
                          when new.status = 'needs_human' then 'needs_human' else 'cancelled' end,
           error_class = case when new.status = 'done' then null else new.error_class end,
           error = case when new.status = 'done' then null else left(new.last_error, 600) end
     where job_id = new.id and finished_at is null;
  end if;
  return new;
end
$$;
create trigger cmd_track_job after update on agency.jobs for each row execute function agency.cmd_track_job();

-- ============================================================ Interventions humaines sur les tâches existantes ============================================================

create table agency.cmd_job_holds (
  id          uuid primary key default gen_random_uuid(),
  job_id      uuid not null,
  reason      text not null check (length(btrim(reason)) between 5 and 500),
  held_by     uuid not null,
  held_at     timestamptz not null default now(),
  released_at timestamptz,
  released_by uuid,
  check ((released_at is null) = (released_by is null))
);
create unique index cmd_job_holds_open_idx on agency.cmd_job_holds (job_id) where released_at is null;
create function agency.cmd_job_holds_guard() returns trigger
language plpgsql
as $$
declare admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; s text;
begin
  if tg_op = 'DELETE' then raise exception 'Les suspensions ne sont jamais supprimées.' using errcode = 'insufficient_privilege'; end if;
  if not agency.cmd_can('tasks.control') then raise exception 'Droit « tasks.control » requis.' using errcode = 'insufficient_privilege'; end if;
  if tg_op = 'INSERT' then
    select status into s from agency.jobs where id = new.job_id;
    if s is distinct from 'queued' then raise exception 'Seule une tâche en file peut être suspendue.' using errcode = 'check_violation'; end if;
    if new.held_by is distinct from admin_id then raise exception 'Auteur de la suspension invalide.' using errcode = 'insufficient_privilege'; end if;
  else
    if old.released_at is not null or new.job_id <> old.job_id or new.reason <> old.reason or new.held_by <> old.held_by or new.held_at <> old.held_at then
      raise exception 'Une suspension ne change que par sa levée.' using errcode = 'insufficient_privilege';
    end if;
    if new.released_by is distinct from admin_id then raise exception 'Auteur de la levée invalide.' using errcode = 'insufficient_privilege'; end if;
    new.released_at := now();
  end if;
  return new;
end
$$;
create trigger cmd_job_holds_guard before insert or update or delete on agency.cmd_job_holds for each row execute function agency.cmd_job_holds_guard();

-- Un humain ne peut ni créer, ni réécrire une tâche : seulement l'annuler (en file, échouée ou en attente d'un humain) ou la suspendre / reprendre (en file, avec suspension consignée).
create function agency.cmd_jobs_human_guard() returns trigger
language plpgsql
as $$
declare held boolean;
begin
  if not agency.is_admin() then return new; end if;
  if not agency.cmd_can('tasks.control') then raise exception 'Droit « tasks.control » requis pour agir sur une tâche.' using errcode = 'insufficient_privilege'; end if;
  if new.id <> old.id or new.step <> old.step or new.business_id is distinct from old.business_id or new.payload <> old.payload or new.idempotency_key <> old.idempotency_key
     or new.input_hash <> old.input_hash or new.attempts <> old.attempts or new.max_attempts <> old.max_attempts or new.locked_by is distinct from old.locked_by
     or new.lease_until is distinct from old.lease_until or new.last_error is distinct from old.last_error or new.error_class is distinct from old.error_class or new.run_id is distinct from old.run_id then
    raise exception 'Un humain ne réécrit pas une tâche : il l''annule, la suspend ou la reprend.' using errcode = 'insufficient_privilege';
  end if;
  if new.status is distinct from old.status then
    if new.status <> 'cancelled' or old.status not in ('queued', 'failed', 'needs_human') then
      raise exception 'Annulation possible seulement pour une tâche en file, échouée ou en attente d''un humain.' using errcode = 'check_violation';
    end if;
  elsif new.available_at is distinct from old.available_at then
    if old.status <> 'queued' then raise exception 'Seule une tâche en file peut être suspendue ou reprise.' using errcode = 'check_violation'; end if;
    if new.available_at = 'infinity' then
      select exists (select 1 from agency.cmd_job_holds h where h.job_id = new.id and h.released_at is null) into held;
      if not held then raise exception 'Suspension non consignée.' using errcode = 'check_violation'; end if;
    elsif old.available_at = 'infinity' then
      select exists (select 1 from agency.cmd_job_holds h where h.job_id = new.id and h.released_at is null) into held;
      if held then raise exception 'Levez d''abord la suspension consignée.' using errcode = 'check_violation'; end if;
    else raise exception 'Le délai d''une tâche n''est pas modifiable par un humain.' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end
$$;
create trigger cmd_jobs_human_guard before update on agency.jobs for each row execute function agency.cmd_jobs_human_guard();

-- ============================================================ Verrous à bail ============================================================

create table agency.cmd_locks (
  name         text primary key check (length(name) between 1 and 120),
  holder       text not null,
  lease_until  timestamptz not null,
  acquired_at  timestamptz not null default now()
);
create function agency.cmd_acquire_lock(_name text, _holder text, _lease interval default interval '2 minutes') returns boolean
language plpgsql
as $$
declare n integer;
begin
  insert into agency.cmd_locks (name, holder, lease_until) values (_name, _holder, now() + _lease)
  on conflict (name) do update set holder = excluded.holder, lease_until = excluded.lease_until, acquired_at = now()
    where agency.cmd_locks.lease_until < now() or agency.cmd_locks.holder = excluded.holder;
  get diagnostics n = row_count;
  return n > 0;
end
$$;
create function agency.cmd_release_lock(_name text, _holder text) returns void
language sql
as $$ update agency.cmd_locks set lease_until = now() - interval '1 second' where name = _name and holder = _holder $$;

-- ============================================================ Demandes de mise en file (aucune seconde file) ============================================================

create table agency.cmd_dispatches (
  id                uuid primary key default gen_random_uuid(),
  step              text not null check (step in ('discover', 'audit', 'research', 'build_demo', 'publish_demo', 'draft_outreach', 'follow_up', 'prepare_package', 'purge_demo')),   -- jamais `provision`
  business_id       uuid,
  payload           jsonb not null default '{}'::jsonb,
  priority          smallint not null default 5 check (priority between 1 and 9),        -- 1 = le plus urgent
  after_dispatch_id uuid references agency.cmd_dispatches(id) on delete restrict,         -- dépendance : la tâche issue de cette demande doit être TERMINÉE
  relaunch_of_job   uuid,                                                                -- relance d'une tâche échouée (même clé d'idempotence)
  request_key       text not null check (length(request_key) between 8 and 200),
  status            text not null default 'pending' check (status in ('pending', 'dispatching', 'dispatched', 'refused', 'cancelled', 'expired')),
  requested_by_kind text not null check (requested_by_kind in ('human', 'orchestrator')),
  requested_by      uuid,
  reason            text check (reason is null or length(reason) <= 500),
  not_before        timestamptz,
  expires_at        timestamptz,
  attempts          integer not null default 0 check (attempts >= 0),
  claimed_by        text,
  claimed_until     timestamptz,
  refusal_reason    text check (refusal_reason is null or length(refusal_reason) <= 600),
  job_id            uuid,
  created_at        timestamptz not null default now(),
  dispatched_at     timestamptz,
  check ((requested_by_kind = 'human') = (requested_by is not null)),
  check ((status = 'dispatching') = (claimed_until is not null)),
  check ((status = 'refused') = (refusal_reason is not null)),
  check (status <> 'dispatched' or dispatched_at is not null)
);
create unique index cmd_dispatches_key_idx on agency.cmd_dispatches (request_key);
create index cmd_dispatches_pending_idx on agency.cmd_dispatches (priority, created_at) where status = 'pending';
create index cmd_dispatches_after_idx on agency.cmd_dispatches (after_dispatch_id) where after_dispatch_id is not null;
create index cmd_dispatches_business_idx on agency.cmd_dispatches (business_id) where business_id is not null;

create function agency.cmd_dispatches_guard() returns trigger
language plpgsql
as $$
declare admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
begin
  if tg_op = 'DELETE' then raise exception 'Les demandes ne sont jamais supprimées.' using errcode = 'insufficient_privilege'; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'pending' or new.attempts <> 0 then raise exception 'Une demande naît en attente.' using errcode = 'check_violation'; end if;
    if agency.is_admin() then
      if new.requested_by_kind <> 'human' or new.requested_by is distinct from admin_id then raise exception 'Auteur de la demande invalide.' using errcode = 'insufficient_privilege'; end if;
      if new.relaunch_of_job is not null then
        if not agency.cmd_can('tasks.control') then raise exception 'Droit « tasks.control » requis pour relancer.' using errcode = 'insufficient_privilege'; end if;
      else
        if not agency.cmd_can('tasks.dispatch') then raise exception 'Droit « tasks.dispatch » requis.' using errcode = 'insufficient_privilege'; end if;
        if new.step not in ('audit', 'research', 'build_demo') or new.business_id is null then
          raise exception 'Étape non planifiable depuis le centre de contrôle (elle se lance depuis son module).' using errcode = 'check_violation';
        end if;
      end if;
    elsif current_user = 'app_prospecting' then
      if new.requested_by_kind <> 'orchestrator' then raise exception 'Demande d''orchestrateur seulement.' using errcode = 'insufficient_privilege'; end if;
    else raise exception 'Rôle non autorisé à demander une tâche.' using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;
  if new.id <> old.id or new.step <> old.step or new.business_id is distinct from old.business_id or new.payload <> old.payload or new.priority <> old.priority
     or new.after_dispatch_id is distinct from old.after_dispatch_id or new.relaunch_of_job is distinct from old.relaunch_of_job or new.request_key <> old.request_key
     or new.requested_by_kind <> old.requested_by_kind or new.requested_by is distinct from old.requested_by or new.created_at <> old.created_at then
    raise exception 'Une demande ne se réécrit pas.' using errcode = 'insufficient_privilege';
  end if;
  if old.status in ('dispatched', 'refused', 'cancelled', 'expired') then raise exception 'Demande terminée : figée.' using errcode = 'insufficient_privilege'; end if;
  if agency.is_admin() then
    if not (old.status = 'pending' and new.status = 'cancelled') or not agency.cmd_can('tasks.control') then
      raise exception 'Un humain ne peut qu''annuler une demande en attente (droit « tasks.control »).' using errcode = 'insufficient_privilege';
    end if;
  elsif not (
       (old.status = 'pending' and new.status in ('dispatching', 'expired', 'refused'))
    or (old.status = 'dispatching' and new.status in ('dispatched', 'refused', 'pending'))) then
    raise exception 'Transition de demande refusée (% → %).', old.status, new.status using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger cmd_dispatches_guard before insert or update or delete on agency.cmd_dispatches for each row execute function agency.cmd_dispatches_guard();

-- Réclamation atomique (verrou de ligne, sans collision entre deux orchestrateurs) : priorité, puis ancienneté ; une dépendance doit avoir sa tâche TERMINÉE.
create function agency.cmd_claim_dispatches(_worker text, _limit integer default 10, _lease interval default interval '2 minutes') returns setof agency.cmd_dispatches
language sql
as $$
  with candidate as (
    select d.id from agency.cmd_dispatches d
     where d.status = 'pending'
       and (d.not_before is null or d.not_before <= now())
       and (d.expires_at is null or d.expires_at > now())
       and (d.after_dispatch_id is null or exists (
             select 1 from agency.cmd_dispatches a join agency.jobs j on j.id = a.job_id
              where a.id = d.after_dispatch_id and a.status = 'dispatched' and j.status = 'done'))
     order by d.priority, d.created_at
     limit _limit
     for update of d skip locked
  )
  update agency.cmd_dispatches d
     set status = 'dispatching', attempts = d.attempts + 1, claimed_by = _worker, claimed_until = now() + _lease
    from candidate c where d.id = c.id
  returning d.*
$$;

-- Reprise après panne : une réclamation expirée repart en attente (trois essais), une demande périmée expire.
create function agency.cmd_recover_dispatches() returns integer
language plpgsql
as $$
declare n integer := 0; m integer;
begin
  update agency.cmd_dispatches set status = 'refused', claimed_by = null, claimed_until = null, refusal_reason = 'Trois essais interrompus : intervention humaine requise.'
   where status = 'dispatching' and claimed_until < now() and attempts >= 3;
  get diagnostics m = row_count; n := n + m;
  update agency.cmd_dispatches set status = 'pending', claimed_by = null, claimed_until = null where status = 'dispatching' and claimed_until < now();
  get diagnostics m = row_count; n := n + m;
  update agency.cmd_dispatches set status = 'expired' where status = 'pending' and expires_at is not null and expires_at <= now();
  get diagnostics m = row_count; n := n + m;
  return n;
end
$$;

-- ============================================================ Incidents (jamais fermés automatiquement, jamais supprimés) ============================================================

create sequence agency.cmd_incident_seq;
create table agency.cmd_incidents (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique default ('INC-' || lpad(nextval('agency.cmd_incident_seq')::text, 5, '0')),
  fingerprint     text not null check (length(fingerprint) between 8 and 300),
  source          text not null check (source in ('job_failed', 'job_needs_human', 'job_stuck', 'job_expired', 'dependency_missing', 'data_inconsistency', 'validation_failed', 'forbidden_attempt', 'agent_error', 'manual')),
  severity        text not null check (severity in ('critical', 'high', 'medium', 'low', 'info')),
  status          text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  title           text not null check (length(btrim(title)) between 3 and 200),
  detail          text check (detail is null or length(detail) <= 2000),
  agent_id        text,
  step            text,
  job_id          uuid,
  business_id     uuid,
  occurrences     integer not null default 1 check (occurrences >= 1),
  first_seen      timestamptz not null default now(),
  last_seen       timestamptz not null default now(),
  assigned_to     uuid references agency.cmd_members(user_id) on delete restrict,
  resolved_by     uuid,
  resolved_at     timestamptz,
  resolution_note text check (resolution_note is null or length(resolution_note) <= 1000),
  reopen_count    integer not null default 0 check (reopen_count >= 0),
  created_by_kind text not null check (created_by_kind in ('system', 'human')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check ((status = 'resolved') = (resolved_at is not null and resolved_by is not null and length(btrim(coalesce(resolution_note, ''))) >= 5))
);
-- Une seule incidence VIVANTE par empreinte : une récidive l'incrémente ; après résolution, une récidive ouvre un NOUVEL incident.
create unique index cmd_incidents_live_idx on agency.cmd_incidents (fingerprint) where status <> 'resolved';
create index cmd_incidents_status_idx on agency.cmd_incidents (status, severity, last_seen desc);
create index cmd_incidents_assigned_idx on agency.cmd_incidents (assigned_to) where assigned_to is not null;
create index cmd_incidents_job_idx on agency.cmd_incidents (job_id) where job_id is not null;
create trigger cmd_incidents_touch before update on agency.cmd_incidents for each row execute function agency.touch_updated_at();

create table agency.cmd_incident_log (
  id          bigint generated always as identity primary key,
  incident_id uuid not null references agency.cmd_incidents(id) on delete restrict,
  at          timestamptz not null default now(),
  actor       text not null,
  kind        text not null check (kind in ('opened', 'occurrence', 'acknowledged', 'assigned', 'comment', 'resolved', 'reopened', 'severity')),
  body        text check (body is null or length(body) <= 2000),
  data        jsonb not null default '{}'::jsonb
);
create index cmd_incident_log_incident_idx on agency.cmd_incident_log (incident_id, id);
create function agency.cmd_incident_log_guard() returns trigger
language plpgsql
as $$
begin
  new.actor := agency.actor_name();
  new.at := now();
  if agency.is_admin() then
    if not agency.cmd_can('incidents.manage') then raise exception 'Droit « incidents.manage » requis.' using errcode = 'insufficient_privilege'; end if;
  elsif new.kind not in ('opened', 'occurrence', 'severity') then
    raise exception 'Seul un humain commente, assigne, acquitte, résout ou rouvre un incident.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger cmd_incident_log_guard before insert on agency.cmd_incident_log for each row execute function agency.cmd_incident_log_guard();
create trigger cmd_incident_log_no_update before update or delete on agency.cmd_incident_log for each row execute function agency.cmd_append_only();

create function agency.cmd_incidents_guard() returns trigger
language plpgsql
as $$
declare admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; rank_old integer; rank_new integer; active_target boolean;
begin
  if tg_op = 'DELETE' then raise exception 'Les incidents ne sont jamais supprimés.' using errcode = 'insufficient_privilege'; end if;
  if tg_op = 'INSERT' then
    if agency.is_admin() then
      if not agency.cmd_can('incidents.manage') then raise exception 'Droit « incidents.manage » requis.' using errcode = 'insufficient_privilege'; end if;
      if new.source <> 'manual' or new.created_by_kind <> 'human' then raise exception 'Un humain ouvre un incident manuel.' using errcode = 'insufficient_privilege'; end if;
    elsif current_user = 'app_prospecting' then
      if new.source = 'manual' or new.created_by_kind <> 'system' then raise exception 'Incident système seulement.' using errcode = 'insufficient_privilege'; end if;
    else raise exception 'Rôle non autorisé à ouvrir un incident.' using errcode = 'insufficient_privilege';
    end if;
    if new.status <> 'open' or new.assigned_to is not null or new.resolved_at is not null or new.reopen_count <> 0 or new.occurrences <> 1 then
      raise exception 'Un incident naît ouvert, non assigné, première occurrence.' using errcode = 'check_violation';
    end if;
    new.first_seen := now(); new.last_seen := now();
    return new;
  end if;
  if new.id <> old.id or new.code <> old.code or new.fingerprint <> old.fingerprint or new.source <> old.source or new.title <> old.title or new.detail is distinct from old.detail
     or new.agent_id is distinct from old.agent_id or new.step is distinct from old.step or new.job_id is distinct from old.job_id or new.business_id is distinct from old.business_id
     or new.created_by_kind <> old.created_by_kind or new.first_seen <> old.first_seen then
    raise exception 'La description d''un incident ne se réécrit pas : on commente.' using errcode = 'insufficient_privilege';
  end if;
  if agency.is_admin() then
    if not agency.cmd_can('incidents.manage') then raise exception 'Droit « incidents.manage » requis.' using errcode = 'insufficient_privilege'; end if;
    if new.occurrences <> old.occurrences or new.last_seen <> old.last_seen or new.severity <> old.severity then raise exception 'Occurrences et gravité sont tenues par le système.' using errcode = 'insufficient_privilege'; end if;
    if new.assigned_to is distinct from old.assigned_to then
      if old.status = 'resolved' then raise exception 'Incident résolu : rouvrez-le avant de l''assigner.' using errcode = 'check_violation'; end if;
      if new.assigned_to is not null then
        select active into active_target from agency.cmd_members where user_id = new.assigned_to;
        if active_target is not true then raise exception 'Responsable inactif ou inconnu.' using errcode = 'check_violation'; end if;
      end if;
    end if;
    if new.status is distinct from old.status then
      if old.status = 'open' and new.status = 'acknowledged' then null;
      elsif old.status in ('open', 'acknowledged') and new.status = 'resolved' then
        if length(btrim(coalesce(new.resolution_note, ''))) < 5 then raise exception 'Une note de résolution est exigée.' using errcode = 'check_violation'; end if;
        new.resolved_by := admin_id; new.resolved_at := now();
      elsif old.status = 'resolved' and new.status = 'open' then
        new.reopen_count := old.reopen_count + 1; new.resolved_by := null; new.resolved_at := null; new.resolution_note := null;
      else raise exception 'Transition d''incident refusée (% → %).', old.status, new.status using errcode = 'check_violation';
      end if;
    elsif new.resolution_note is distinct from old.resolution_note or new.resolved_by is distinct from old.resolved_by or new.resolved_at is distinct from old.resolved_at or new.reopen_count <> old.reopen_count then
      raise exception 'Résolution modifiable seulement par changement de statut.' using errcode = 'check_violation';
    end if;
  else
    -- Le système compte les récidives et peut aggraver ; il ne ferme, n'assigne, ni n'acquitte jamais.
    if new.status <> old.status or new.assigned_to is distinct from old.assigned_to or new.resolved_at is distinct from old.resolved_at or new.resolved_by is distinct from old.resolved_by
       or new.resolution_note is distinct from old.resolution_note or new.reopen_count <> old.reopen_count then
      raise exception 'Seul un humain acquitte, assigne, résout ou rouvre un incident.' using errcode = 'insufficient_privilege';
    end if;
    if old.status = 'resolved' then raise exception 'Incident résolu : une récidive ouvre un nouvel incident.' using errcode = 'check_violation'; end if;
    rank_old := array_position(array['info', 'low', 'medium', 'high', 'critical'], old.severity);
    rank_new := array_position(array['info', 'low', 'medium', 'high', 'critical'], new.severity);
    if rank_new < rank_old then raise exception 'Le système n''atténue jamais la gravité.' using errcode = 'check_violation'; end if;
    if new.occurrences < old.occurrences then raise exception 'Les occurrences ne diminuent pas.' using errcode = 'check_violation'; end if;
  end if;
  return new;
end
$$;
create trigger cmd_incidents_guard before insert or update or delete on agency.cmd_incidents for each row execute function agency.cmd_incidents_guard();

create function agency.cmd_incidents_audit() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    insert into agency.cmd_incident_log (incident_id, kind, body, data, actor) values (new.id, 'opened', left(new.title, 500), jsonb_build_object('severity', new.severity, 'source', new.source), 'x');
    return new;
  end if;
  if new.status is distinct from old.status then
    insert into agency.cmd_incident_log (incident_id, kind, body, data, actor)
    values (new.id, case new.status when 'acknowledged' then 'acknowledged' when 'resolved' then 'resolved' else 'reopened' end, left(coalesce(new.resolution_note, old.resolution_note), 1000), jsonb_build_object('from', old.status, 'to', new.status), 'x');
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into agency.cmd_incident_log (incident_id, kind, data, actor) values (new.id, 'assigned', jsonb_build_object('from', old.assigned_to, 'to', new.assigned_to), 'x');
  end if;
  if new.occurrences > old.occurrences then
    insert into agency.cmd_incident_log (incident_id, kind, data, actor) values (new.id, 'occurrence', jsonb_build_object('occurrences', new.occurrences), 'x');
  end if;
  if new.severity is distinct from old.severity then
    insert into agency.cmd_incident_log (incident_id, kind, data, actor) values (new.id, 'severity', jsonb_build_object('from', old.severity, 'to', new.severity), 'x');
  end if;
  return new;
end
$$;
create trigger cmd_incidents_audit after insert or update on agency.cmd_incidents for each row execute function agency.cmd_incidents_audit();

-- ============================================================ Décisions humaines liées à l'objet ET à sa version exacte ============================================================

create table agency.cmd_approval_decisions (
  id             uuid primary key default gen_random_uuid(),
  object_type    text not null check (object_type in ('build_review', 'outreach_message', 'quote_version', 'handoff', 'spec_version')),   -- jamais un paiement : se confirme dans Ventes
  object_id      uuid not null,
  object_version text not null check (length(object_version) between 4 and 200),                                                           -- empreinte / version exacte au moment de la décision
  decision       text not null check (decision in ('approved', 'rejected', 'correction_requested', 'suspended', 'released')),
  reason         text check (reason is null or length(reason) <= 1000),
  decided_by     uuid not null,
  actor_role     text not null,
  executed       boolean not null default false,                                                                                        -- l'action a-t-elle été appliquée dans le module d'origine ?
  result_note    text check (result_note is null or length(result_note) <= 500),
  created_at     timestamptz not null default now(),
  check (decision in ('approved', 'released') or length(btrim(coalesce(reason, ''))) >= 5)
);
create index cmd_approval_object_idx on agency.cmd_approval_decisions (object_type, object_id, created_at desc);
create function agency.cmd_approval_domain(_type text) returns text
language sql immutable
as $$ select case _type when 'build_review' then 'builder' when 'outreach_message' then 'outreach' when 'quote_version' then 'sales' when 'handoff' then 'sales' when 'spec_version' then 'onboarding' end $$;
create function agency.cmd_approvals_guard() returns trigger
language plpgsql
as $$
declare admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; last_decision text;
begin
  if tg_op <> 'INSERT' then raise exception 'Cet historique est en ajout seul.' using errcode = 'insufficient_privilege'; end if;
  if not agency.is_admin() or new.decided_by is distinct from admin_id then raise exception 'Seul un humain décide.' using errcode = 'insufficient_privilege'; end if;
  if not agency.cmd_can('approvals.decide.' || agency.cmd_approval_domain(new.object_type)) then
    raise exception 'Droit « approvals.decide.% » requis.', agency.cmd_approval_domain(new.object_type) using errcode = 'insufficient_privilege';
  end if;
  new.actor_role := agency.cmd_member_role();
  -- une suspension vaut pour la version EXACTE sur laquelle elle a été posée : un objet modifié depuis est une autre version, à décider de nouveau
  select decision into last_decision from agency.cmd_approval_decisions where object_type = new.object_type and object_id = new.object_id and object_version = new.object_version order by created_at desc, id desc limit 1;
  if last_decision = 'suspended' and new.decision not in ('released') then raise exception 'Objet suspendu : levez d''abord la suspension.' using errcode = 'check_violation'; end if;
  if new.decision = 'released' and last_decision is distinct from 'suspended' then raise exception 'Aucune suspension à lever.' using errcode = 'check_violation'; end if;
  new.created_at := now();
  return new;
end
$$;
create trigger cmd_approvals_guard before insert on agency.cmd_approval_decisions for each row execute function agency.cmd_approvals_guard();
create trigger cmd_approvals_no_change before update or delete on agency.cmd_approval_decisions for each row execute function agency.cmd_append_only();

-- ============================================================ Notifications internes ============================================================

create table agency.cmd_notifications (
  id            uuid primary key default gen_random_uuid(),
  kind          text not null check (length(kind) between 1 and 80),
  severity      text not null default 'info' check (severity in ('critical', 'high', 'medium', 'low', 'info')),
  title         text not null check (length(btrim(title)) between 3 and 200),
  body          text check (body is null or length(body) <= 1000),
  link          text check (link is null or link ~ '^/[A-Za-z0-9/_\-?=&.]*$'),                  -- lien interne seulement
  audience_role text check (audience_role is null or audience_role in ('super_admin', 'admin', 'sales_manager', 'tech_manager', 'project_manager', 'observer')),
  dedupe_key    text not null check (length(dedupe_key) between 1 and 300) unique,
  created_at    timestamptz not null default now()
);
create index cmd_notifications_created_idx on agency.cmd_notifications (created_at desc);
create trigger cmd_notifications_no_change before update or delete on agency.cmd_notifications for each row execute function agency.cmd_append_only();

create table agency.cmd_notification_reads (
  notification_id uuid not null references agency.cmd_notifications(id) on delete restrict,
  user_id         uuid not null,
  read_at         timestamptz not null default now(),
  primary key (notification_id, user_id)
);
create function agency.cmd_reads_guard() returns trigger
language plpgsql
as $$
begin
  if not agency.is_admin() or new.user_id is distinct from nullif(current_setting('app.admin_user_id', true), '')::uuid then
    raise exception 'On ne marque lu que pour soi.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger cmd_reads_guard before insert on agency.cmd_notification_reads for each row execute function agency.cmd_reads_guard();
create trigger cmd_reads_no_change before update or delete on agency.cmd_notification_reads for each row execute function agency.cmd_append_only();

-- ============================================================ RLS et privilèges ============================================================

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'agency' and tablename like 'cmd\_%' loop
    execute format('alter table agency.%I enable row level security', t);
    execute format('revoke all on agency.%I from public', t);
    execute format('grant select on agency.%I to app_prospecting, app_admin', t);
    execute format('create policy prospecting_select on agency.%I for select to app_prospecting using (true)', t);
    execute format('create policy admin_select on agency.%I for select to app_admin using (agency.is_admin())', t);
  end loop;
end
$$;
grant usage on sequence agency.cmd_incident_seq to app_prospecting;
grant usage on sequence agency.cmd_events_id_seq, agency.cmd_incident_log_id_seq to app_prospecting, app_admin, app_production;

-- Rôles : lecture ; écritures humaines gardées par les déclencheurs ci-dessus.
grant insert, update on agency.cmd_members to app_admin;
create policy admin_write on agency.cmd_members for insert to app_admin with check (agency.is_admin());
create policy admin_update on agency.cmd_members for update to app_admin using (agency.is_admin()) with check (agency.is_admin());

grant insert on agency.cmd_events to app_prospecting, app_admin, app_production;
create policy any_insert on agency.cmd_events for insert to app_prospecting with check (true);
create policy admin_insert on agency.cmd_events for insert to app_admin with check (agency.is_admin());
create policy production_insert on agency.cmd_events for insert to app_production with check (true);

grant select, insert, update on agency.cmd_job_runs to app_prospecting;
create policy prospecting_insert on agency.cmd_job_runs for insert to app_prospecting with check (step <> 'provision');
create policy prospecting_update on agency.cmd_job_runs for update to app_prospecting using (step <> 'provision') with check (step <> 'provision');
grant select, insert, update on agency.cmd_job_runs to app_production;
create policy production_select on agency.cmd_job_runs for select to app_production using (step = 'provision');
create policy production_insert on agency.cmd_job_runs for insert to app_production with check (step = 'provision');
create policy production_update on agency.cmd_job_runs for update to app_production using (step = 'provision') with check (step = 'provision');
-- Les pages lisent les tentatives sans voir `provision` (la politique de lecture du rôle de prospection est volontairement plus étroite).
drop policy prospecting_select on agency.cmd_job_runs;
create policy prospecting_select on agency.cmd_job_runs for select to app_prospecting using (step <> 'provision');

grant insert, update on agency.cmd_job_holds to app_admin;
create policy admin_write on agency.cmd_job_holds for insert to app_admin with check (agency.is_admin());
create policy admin_update on agency.cmd_job_holds for update to app_admin using (agency.is_admin()) with check (agency.is_admin());

grant insert, update on agency.cmd_locks to app_prospecting;
create policy prospecting_write on agency.cmd_locks for insert to app_prospecting with check (true);
create policy prospecting_update on agency.cmd_locks for update to app_prospecting using (true) with check (true);

grant insert, update on agency.cmd_dispatches to app_prospecting, app_admin;
create policy prospecting_insert on agency.cmd_dispatches for insert to app_prospecting with check (requested_by_kind = 'orchestrator');
create policy prospecting_update on agency.cmd_dispatches for update to app_prospecting using (true) with check (true);
create policy admin_insert on agency.cmd_dispatches for insert to app_admin with check (agency.is_admin());
create policy admin_update on agency.cmd_dispatches for update to app_admin using (agency.is_admin()) with check (agency.is_admin());

grant insert, update on agency.cmd_incidents to app_prospecting, app_admin;
create policy prospecting_insert on agency.cmd_incidents for insert to app_prospecting with check (created_by_kind = 'system');
create policy prospecting_update on agency.cmd_incidents for update to app_prospecting using (true) with check (true);
create policy admin_insert on agency.cmd_incidents for insert to app_admin with check (agency.is_admin());
create policy admin_update on agency.cmd_incidents for update to app_admin using (agency.is_admin()) with check (agency.is_admin());
grant insert on agency.cmd_incident_log to app_prospecting, app_admin;
create policy prospecting_insert on agency.cmd_incident_log for insert to app_prospecting with check (true);
create policy admin_insert on agency.cmd_incident_log for insert to app_admin with check (agency.is_admin());

grant insert on agency.cmd_approval_decisions to app_admin;
create policy admin_insert on agency.cmd_approval_decisions for insert to app_admin with check (agency.is_admin());

grant insert on agency.cmd_notifications to app_prospecting, app_admin;
create policy prospecting_insert on agency.cmd_notifications for insert to app_prospecting with check (true);
create policy admin_insert on agency.cmd_notifications for insert to app_admin with check (agency.is_admin());
grant insert on agency.cmd_notification_reads to app_admin;
create policy admin_insert on agency.cmd_notification_reads for insert to app_admin with check (agency.is_admin());

-- Un humain agit sur les tâches existantes (annuler, suspendre, reprendre) : jamais sur `provision`, jamais en réécrivant la tâche (déclencheur cmd_jobs_human_guard).
-- La migration 7 donnait au rôle d'administration une politique « admin_all » (FOR ALL) sur toutes les tables, `agency.jobs` comprise : les politiques sont
-- permissives (cumulées par OU), donc une restriction `step <> 'provision'` ajoutée à côté ne restreignait RIEN. On remplace donc `admin_all` sur cette seule table
-- (aucune donnée touchée) : l'humain ne voit ni ne modifie `provision`, et ne CRÉE plus aucune tâche (la création passe par agency.enqueue_job, rôle de prospection ou de production).
drop policy admin_all on agency.jobs;
revoke insert on agency.jobs from app_admin;
grant select, update on agency.jobs to app_admin;
create policy admin_jobs_select on agency.jobs for select to app_admin using (agency.is_admin() and step <> 'provision');
create policy admin_jobs_update on agency.jobs for update to app_admin using (agency.is_admin() and step <> 'provision') with check (agency.is_admin() and step <> 'provision');

grant execute on function agency.cmd_member_role(), agency.cmd_can(text), agency.cmd_acquire_lock(text, text, interval), agency.cmd_release_lock(text, text),
  agency.cmd_claim_dispatches(text, integer, interval), agency.cmd_recover_dispatches(), agency.cmd_log(text, text, text, uuid, jsonb, text), agency.cmd_approval_domain(text) to app_prospecting, app_admin;
