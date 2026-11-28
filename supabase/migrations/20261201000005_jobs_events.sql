-- Migration 5/7 : file de tâches (orchestrateur) et journal d'événements.
--
-- La file est dans la base : plusieurs travailleurs sans collision (FOR UPDATE SKIP LOCKED),
-- reprise après panne (baux expirés remis en file), et une clé d'idempotence qui empêche de
-- rejouer une étape déjà terminée.

create table agency.jobs (
  id              uuid primary key default gen_random_uuid(),
  run_id          uuid references agency.runs(id) on delete set null,
  business_id     uuid references agency.businesses(id) on delete cascade,
  step            text not null check (step in (
    'discover', 'audit', 'research', 'build_demo', 'publish_demo', 'draft_outreach', 'follow_up',
    'prepare_package', 'provision', 'purge_demo'
  )),
  status          text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'needs_human', 'cancelled')),
  attempts        integer not null default 0 check (attempts >= 0),
  max_attempts    integer not null default 3 check (max_attempts between 1 and 10),
  idempotency_key text not null check (length(idempotency_key) > 0),
  input_hash      char(64) not null check (input_hash ~ '^[0-9a-f]{64}$'),
  payload         jsonb not null default '{}'::jsonb,
  available_at    timestamptz not null default now(),
  lease_until     timestamptz,
  locked_by       text,
  last_error      text,
  error_class     text check (error_class in ('transient', 'permanent', 'needs_human')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check ((status = 'running') = (lease_until is not null))
);
create index jobs_run_idx on agency.jobs (run_id);
create index jobs_business_idx on agency.jobs (business_id);
create index jobs_claim_idx on agency.jobs (available_at, created_at) where status = 'queued';
create index jobs_lease_idx on agency.jobs (lease_until) where status = 'running';
-- Une clé d'idempotence ne peut exister qu'une fois tant que la tâche est en file, en cours ou terminée.
-- Une tâche échouée peut être relancée avec la même clé.
create unique index jobs_idempotency_idx on agency.jobs (idempotency_key) where status in ('queued', 'running', 'done');
create trigger jobs_touch before update on agency.jobs
  for each row execute function agency.touch_updated_at();

create table agency.events (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor       text not null check (length(actor) > 0),        -- 'agent:<id>', 'role:<nom>' ou 'human:<uuid>'
  type        text not null check (length(type) > 0),
  -- Identifiants opaques, volontairement SANS clé étrangère : un ON DELETE SET NULL modifierait le journal,
  -- ce qui contredit l'ajout seul et bloquerait l'effacement d'un prospect (opposition). Le journal ne doit
  -- contenir aucune donnée personnelle : seulement des identifiants, des statuts et des compteurs.
  business_id uuid,
  job_id      uuid,
  data        jsonb not null default '{}'::jsonb
);
create index events_business_idx on agency.events (business_id, at desc);
create index events_job_idx on agency.events (job_id);
create index events_type_idx on agency.events (type, at desc);

-- Journal en ajout seul : ni modification ni suppression, même pour le propriétaire des tables.
create function agency.events_append_only() returns trigger
language plpgsql
as $$
begin
  raise exception 'Le journal des événements est en ajout seul.' using errcode = 'insufficient_privilege';
end
$$;
create trigger events_no_update before update or delete on agency.events
  for each row execute function agency.events_append_only();

-- Mise en file idempotente : renvoie NULL si la tâche existe déjà (en file, en cours ou terminée).
create function agency.enqueue_job(
  _step text, _business uuid, _run uuid, _payload jsonb, _key text, _input_hash text, _max_attempts integer default 3
) returns uuid
language sql
as $$
  insert into agency.jobs (step, business_id, run_id, payload, idempotency_key, input_hash, max_attempts)
  values (_step, _business, _run, coalesce(_payload, '{}'::jsonb), _key, _input_hash, _max_attempts)
  on conflict (idempotency_key) where status in ('queued', 'running', 'done') do nothing
  returning id
$$;

-- Réclame une tâche. La RLS limite ce que chaque rôle voit : le runner de prospection ne voit jamais `provision`.
create function agency.claim_job(_steps text[], _worker text, _lease interval default interval '5 minutes')
returns setof agency.jobs
language sql
as $$
  with candidate as (
    select id from agency.jobs
    where status = 'queued' and available_at <= now() and step = any(_steps)
    order by available_at, created_at
    limit 1
    for update skip locked
  )
  update agency.jobs j
     set status = 'running', attempts = j.attempts + 1, locked_by = _worker, lease_until = now() + _lease
    from candidate c
   where j.id = c.id
  returning j.*
$$;

create function agency.complete_job(_id uuid) returns void
language sql
as $$
  update agency.jobs
     set status = 'done', lease_until = null, locked_by = null, last_error = null, error_class = null
   where id = _id and status = 'running'
$$;

-- Échec : transitoire avec essais restants → remise en file avec délai ; sinon échec définitif ;
-- besoin d'un humain → needs_human.
create function agency.fail_job(_id uuid, _class text, _error text, _retry_after interval default interval '1 minute')
returns void
language sql
as $$
  update agency.jobs
     set status = case
           when _class = 'needs_human' then 'needs_human'
           when _class = 'transient' and attempts < max_attempts then 'queued'
           else 'failed'
         end,
         available_at = case when _class = 'transient' and attempts < max_attempts then now() + _retry_after else available_at end,
         lease_until = null, locked_by = null, last_error = _error, error_class = _class
   where id = _id and status = 'running'
$$;

-- Reprise après panne : les tâches dont le bail a expiré repartent en file, ou échouent si les essais sont épuisés.
create function agency.requeue_expired_jobs() returns integer
language sql
as $$
  with expired as (
    update agency.jobs
       set status = case when attempts < max_attempts then 'queued' else 'failed' end,
           lease_until = null, locked_by = null,
           last_error = 'Bail expiré (travailleur interrompu).', error_class = 'transient'
     where status = 'running' and lease_until < now()
    returning 1
  )
  select count(*)::integer from expired
$$;
