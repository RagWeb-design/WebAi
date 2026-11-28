-- Migration 9/9 : dossiers de recherche commerciale (agent 3, Business Research).
--
-- NE PAS APPLIQUER À DISTANCE sans approbation explicite.
--
-- Principes portés par la base (et non par le seul code) :
--  * « aucune affirmation sans preuve » : un fait CONFIRMED doit avoir au moins une preuve (source + extrait),
--    vérifié à la validation de la transaction ; un fait INFERRED doit citer ses fondements ; un fait UNKNOWN n'a pas de valeur ;
--  * décision D-013 (Google Places, question juridique ouverte) : aucune source `google_places` ne peut être enregistrée
--    comme source de recherche (la liste des fournisseurs autorisés l'exclut) ;
--  * une hypothèse n'est jamais présentée comme une certitude : confiance plafonnée à 0,75 pour INFERRED ;
--  * un dossier par tâche (`job_id` unique) : une reprise après panne ne crée aucun doublon ;
--  * aucun accès pour le rôle de production ni pour les paiements : seuls prospection (écriture) et tableau de bord (lecture, mise à jour).

create table agency.research_dossiers (
  id                   uuid primary key default gen_random_uuid(),
  business_id          uuid not null references agency.businesses(id) on delete cascade,
  job_id               uuid,
  input_hash           char(64) not null check (input_hash ~ '^[0-9a-f]{64}$'), -- empreinte de l'entrée de recherche : un dossier récent identique est réutilisé
  schema_version       text not null check (schema_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  status               text not null check (status in ('complete', 'incomplete')),
  completeness         smallint not null check (completeness between 0 and 100),
  completeness_formula text not null,
  dossier              jsonb not null,
  fact_counts          jsonb not null default '{}'::jsonb,
  restricted_excluded  text[] not null default '{}',                -- fournisseurs écartés (ex. google_places, D-013)
  duration_ms          integer check (duration_ms >= 0),
  created_at           timestamptz not null default now(),
  check (jsonb_typeof(dossier) = 'object' and dossier ->> 'schema_version' = schema_version)
);
create unique index research_dossiers_job_idx on agency.research_dossiers (job_id) where job_id is not null;
create index research_dossiers_business_idx on agency.research_dossiers (business_id, created_at desc);

-- Sources consultées. Google Places est volontairement absent de la liste (décision D-013 ouverte).
create table agency.research_sources (
  id             uuid primary key default gen_random_uuid(),
  dossier_id     uuid not null references agency.research_dossiers(id) on delete cascade,
  business_id    uuid not null references agency.businesses(id) on delete cascade,
  provider       text not null check (provider in ('internal', 'website', 'social_links', 'directory', 'institutional', 'fixture')),
  kind           text not null check (kind in ('internal_record', 'official_website', 'social_link', 'directory', 'institutional')),
  url            text check (url ~ '^https?://'),
  title          text,
  fetched_at     timestamptz not null default now(),
  http_status    integer check (http_status between 100 and 599),
  content_sha256 char(64) check (content_sha256 ~ '^[0-9a-f]{64}$'),
  bytes          integer check (bytes >= 0),
  status         text not null check (status in ('ok', 'blocked_robots', 'blocked_destination', 'error', 'skipped', 'not_html')),
  note           text,
  reliability    numeric(3, 2) not null check (reliability between 0 and 1),
  check (url is not null or kind = 'internal_record')
);
create index research_sources_dossier_idx on agency.research_sources (dossier_id);
create index research_sources_business_idx on agency.research_sources (business_id);

create table agency.research_facts (
  id               uuid primary key default gen_random_uuid(),
  dossier_id       uuid not null references agency.research_dossiers(id) on delete cascade,
  business_id      uuid not null references agency.businesses(id) on delete cascade,
  key              text not null check (key ~ '^[a-z_]+(\.[a-z_]+)+$'),
  value            text,
  value_json       jsonb,
  normalized_value text,                                              -- pour le dédoublonnage et la détection des contradictions
  status           text not null check (status in ('CONFIRMED', 'INFERRED', 'UNKNOWN')),
  confidence       numeric(3, 2) not null check (confidence between 0 and 1),
  self_declared    boolean not null default false,                    -- affirmation commerciale de l'entreprise : observée, pas vérifiée
  basis            jsonb not null default '[]'::jsonb,                -- fondements d'une hypothèse (clés ou identifiants de faits)
  unknown_reason   text,
  conflict         boolean not null default false,
  created_at       timestamptz not null default now(),
  check ((status = 'UNKNOWN') = (value is null and value_json is null)),
  check (status <> 'UNKNOWN' or unknown_reason is not null),
  check (status <> 'INFERRED' or jsonb_array_length(basis) > 0),
  check (status <> 'INFERRED' or confidence <= 0.75),                 -- une hypothèse n'est jamais une certitude
  check (status <> 'UNKNOWN' or confidence = 0)
);
create index research_facts_dossier_idx on agency.research_facts (dossier_id, key);
create index research_facts_business_idx on agency.research_facts (business_id);

-- Preuves : chaque fait CONFIRMED en a au moins une (source + extrait observé).
create table agency.research_evidence (
  id             uuid primary key default gen_random_uuid(),
  fact_id        uuid not null references agency.research_facts(id) on delete cascade,
  source_id      uuid not null references agency.research_sources(id) on delete cascade,
  evidence_type  text not null check (evidence_type in ('structured_data', 'official_text', 'meta_tag', 'published_link', 'internal_record', 'directory_listing', 'stylesheet')),
  snippet        text not null check (length(btrim(snippet)) between 1 and 400),
  observed_value text,
  confidence     numeric(3, 2) not null check (confidence between 0 and 1),
  collected_at   timestamptz not null default now()
);
create index research_evidence_fact_idx on agency.research_evidence (fact_id);
create index research_evidence_source_idx on agency.research_evidence (source_id);

-- « Aucune affirmation sans preuve », contrôlée à la VALIDATION de la transaction : un fait CONFIRMED sans preuve
-- fait échouer l'enregistrement du dossier entier.
create function agency.research_fact_needs_evidence() returns trigger
language plpgsql
as $$
begin
  if new.status = 'CONFIRMED' and not exists (select 1 from agency.research_evidence e where e.fact_id = new.id) then
    raise exception 'Fait CONFIRMED sans preuve : % (%)', new.key, new.id using errcode = 'check_violation';
  end if;
  return null;
end
$$;
create constraint trigger research_facts_evidence_required
  after insert or update on agency.research_facts
  deferrable initially deferred
  for each row execute function agency.research_fact_needs_evidence();

-- Privilèges : refus par défaut. Écriture pour la prospection, lecture et mise à jour pour le tableau de bord ;
-- AUCUN accès pour le rôle de production.
alter table agency.research_dossiers enable row level security;
alter table agency.research_sources enable row level security;
alter table agency.research_facts enable row level security;
alter table agency.research_evidence enable row level security;

do $$
declare t text;
begin
  for t in select unnest(array['research_dossiers', 'research_sources', 'research_facts', 'research_evidence']) loop
    execute format('grant select, insert on agency.%I to app_prospecting', t);
    execute format('create policy prospecting_select on agency.%I for select to app_prospecting using (true)', t);
    execute format('create policy prospecting_insert on agency.%I for insert to app_prospecting with check (true)', t);
    execute format('grant select, insert, update on agency.%I to app_admin', t);
    execute format('create policy admin_all on agency.%I for all to app_admin using (agency.is_admin()) with check (agency.is_admin())', t);
    execute format('revoke all on agency.%I from public', t);
  end loop;
end
$$;
