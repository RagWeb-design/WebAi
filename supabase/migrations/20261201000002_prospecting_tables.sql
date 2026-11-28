-- Migration 2/7 : données de prospection.
-- campaigns, runs, businesses, contacts, suppression_list, facts, audits, scores.
--
-- Invariants portés par la base (et non par le code applicatif) :
--  * un prospect naît toujours au statut `detected` ;
--  * (source, source_id) est unique : pas de doublon par source ;
--  * aucun fait public sans URL de source ;
--  * valeurs bornées (scores 0..100, confiance 0..1, coordonnées valides).

create table agency.campaigns (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null unique check (length(btrim(name)) > 0),
  sector              text not null check (length(btrim(sector)) > 0),
  city                text not null check (length(btrim(city)) > 0),
  country_code        char(2) not null default 'GN',
  max_results_per_run integer not null default 40 check (max_results_per_run between 1 and 200),
  enabled             boolean not null default true,
  schedule_cron       text,                                  -- NULL : lancement manuel uniquement
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create trigger campaigns_touch before update on agency.campaigns
  for each row execute function agency.touch_updated_at();

create table agency.runs (
  id          uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references agency.campaigns(id) on delete restrict,
  trigger     text not null check (trigger in ('manual', 'scheduled')),
  status      text not null default 'running' check (status in ('running', 'succeeded', 'failed', 'paused')),
  counters    jsonb not null default '{}'::jsonb,            -- métriques libres du run (trouvés, doublons, erreurs)
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  check (finished_at is null or finished_at >= started_at)
);
create index runs_campaign_started_idx on agency.runs (campaign_id, started_at desc);

create table agency.businesses (
  id                uuid primary key default gen_random_uuid(),
  campaign_id       uuid references agency.campaigns(id) on delete set null, -- NULL : saisie manuelle
  source            text not null check (source in ('google_places', 'openstreetmap', 'manual', 'fixture')),
  source_id         text not null check (length(btrim(source_id)) > 0),
  name              text not null check (length(btrim(name)) > 0),
  normalized_name   text not null check (length(normalized_name) > 0),
  category          text not null default 'unknown',         -- catégorie brute de la source
  sector            text not null default 'unknown',         -- secteur retenu (modèle de site)
  sector_confidence numeric(3, 2) not null default 0 check (sector_confidence between 0 and 1),
  address           text,
  city              text,
  country_code      char(2) not null default 'GN',
  lat               double precision,
  lng               double precision,
  phone_e164        text check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  website_url       text,                                    -- NULL : aucun site connu (signal commercial)
  website_domain    text,
  facebook_url      text,
  status            text not null default 'detected' check (status in (
    'detected', 'analyzed', 'demo_created', 'proposal_presented', 'interested', 'accepted',
    'package_ready', 'deposit_confirmed', 'client_accounts_ready', 'domain_purchased', 'vercel_ready',
    'supabase_ready', 'staging_deployed', 'staging_validated', 'balance_confirmed', 'live', 'delivered',
    'refused', 'demo_expired', 'dormant', 'excluded', 'errored', 'suspended', 'maintenance'
  )),
  previous_status   text,                                    -- renseigné par le déclencheur lors d'un arrêt
  status_changed_at timestamptz not null default now(),
  discovered_at     timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (source, source_id),
  check ((lat is null) = (lng is null)),
  check (lat is null or (lat between -90 and 90 and lng between -180 and 180)),
  check ((status in ('errored', 'suspended', 'dormant')) = (previous_status is not null))
);
create index businesses_status_idx on agency.businesses (status);
create index businesses_campaign_idx on agency.businesses (campaign_id);
create index businesses_dedupe_idx on agency.businesses (normalized_name, city);
create index businesses_phone_idx on agency.businesses (phone_e164) where phone_e164 is not null;
create index businesses_domain_idx on agency.businesses (website_domain) where website_domain is not null;
create trigger businesses_touch before update on agency.businesses
  for each row execute function agency.touch_updated_at();

create table agency.contacts (
  id                     uuid primary key default gen_random_uuid(),
  business_id            uuid not null references agency.businesses(id) on delete cascade,
  channel                text not null check (channel in ('phone', 'whatsapp', 'email', 'facebook', 'website_form')),
  value                  text not null check (length(btrim(value)) > 0),
  is_public_professional boolean not null default true,      -- coordonnée publiée à titre professionnel
  opted_out_at           timestamptz,
  created_at             timestamptz not null default now(),
  unique (business_id, channel, value)
);
create index contacts_channel_value_idx on agency.contacts (channel, value);

-- Valeurs exclues, conservées sous forme hachée (sha256 de la valeur normalisée : minuscules, sans espaces
-- de bord). Sans clé étrangère : l'exclusion survit à la suppression des données du prospect.
create table agency.suppression_list (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('phone', 'email', 'place', 'domain')),
  value_hash char(64) not null check (value_hash ~ '^[0-9a-f]{64}$'),
  reason     text not null check (reason in ('opt_out', 'refused', 'legal')),
  created_at timestamptz not null default now(),
  unique (kind, value_hash)
);

-- Règle « aucun fait sans source » : un fait provient d'une source nommée ; les sources web exigent une URL.
create table agency.facts (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references agency.businesses(id) on delete cascade,
  key          text not null check (length(btrim(key)) > 0),
  value        text not null check (length(btrim(value)) > 0),
  source_kind  text not null check (source_kind in (
    'google_places', 'public_website', 'public_directory', 'client_confirmed', 'manual', 'fixture'
  )),
  source_url   text,
  retrieved_at timestamptz not null default now(),
  confidence   numeric(3, 2) not null check (confidence between 0 and 1),
  verified     boolean not null default false,
  verified_by  uuid,
  unique (business_id, key, source_kind),
  check (source_kind not in ('public_website', 'public_directory') or source_url is not null),
  check (not verified or verified_by is not null or source_kind in ('google_places', 'client_confirmed', 'fixture'))
);

create table agency.audits (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references agency.businesses(id) on delete cascade,
  url                text,                                    -- NULL : aucun site à auditer
  fetched_at         timestamptz not null default now(),
  http_status        integer check (http_status between 100 and 599),
  https              boolean,                                 -- NULL : inconnu
  mobile_friendly    boolean,
  perf_score         smallint check (perf_score between 0 and 100),
  a11y_score         smallint check (a11y_score between 0 and 100),
  seo_score          smallint check (seo_score between 0 and 100),
  tech               jsonb not null default '{}'::jsonb,
  problems           jsonb not null default '[]'::jsonb,
  obsolescence_score smallint not null check (obsolescence_score between 0 and 100),
  rubric_version     text not null,
  created_at         timestamptz not null default now()
);
create index audits_business_idx on agency.audits (business_id, created_at desc);

create table agency.scores (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references agency.businesses(id) on delete cascade,
  total           smallint not null check (total between 0 and 100),
  components      jsonb not null default '{}'::jsonb,
  formula_version text not null,
  created_at      timestamptz not null default now()
);
create index scores_business_idx on agency.scores (business_id, created_at desc);
