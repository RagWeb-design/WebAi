-- Migration 3/7 : modèles, configurations de site, déploiements de démonstration, messages, tâches.
--
-- Démonstrations : jamais de projet par prospect. Une démonstration est une ligne `site_configs`
-- (kind = 'demo') avec une date d'expiration obligatoire, publiée sur une infrastructure mutualisée.

create table agency.templates (
  id         uuid primary key default gen_random_uuid(),
  slug       text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  sector     text not null check (length(btrim(sector)) > 0),
  name       text not null check (length(btrim(name)) > 0),
  created_at timestamptz not null default now()
);

create table agency.template_versions (
  id          uuid primary key default gen_random_uuid(),
  template_id uuid not null references agency.templates(id) on delete restrict,
  version     text not null check (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  schema      jsonb not null,                                 -- schéma JSON du contenu attendu
  status      text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  created_at  timestamptz not null default now(),
  unique (template_id, version)
);

create table agency.site_configs (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references agency.businesses(id) on delete cascade,
  kind                text not null check (kind in ('demo', 'production')),
  template_version_id uuid not null references agency.template_versions(id) on delete restrict,
  theme               jsonb not null default '{}'::jsonb,
  content             jsonb not null default '{}'::jsonb,
  status              text not null default 'draft' check (status in ('draft', 'qa_failed', 'ready', 'published', 'purged')),
  qa_report           jsonb not null default '{}'::jsonb,
  expires_at          timestamptz,
  purged_at           timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (kind = 'production' or expires_at is not null),    -- toute démonstration expire
  check ((status = 'purged') = (purged_at is not null))
);
create index site_configs_business_idx on agency.site_configs (business_id);
create index site_configs_template_version_idx on agency.site_configs (template_version_id);
create index site_configs_expiry_idx on agency.site_configs (expires_at) where kind = 'demo' and status <> 'purged';
-- Une seule démonstration active par prospect.
create unique index site_configs_one_active_demo_idx on agency.site_configs (business_id)
  where kind = 'demo' and status <> 'purged';
create trigger site_configs_touch before update on agency.site_configs
  for each row execute function agency.touch_updated_at();

create table agency.deployments (
  id             uuid primary key default gen_random_uuid(),
  site_config_id uuid not null references agency.site_configs(id) on delete cascade,
  kind           text not null check (kind in ('demo', 'production')),
  provider       text not null check (provider in ('shared_static', 'vercel_client')),
  url            text not null check (url ~ '^https://'),
  status         text not null default 'pending' check (status in ('pending', 'live', 'failed', 'purged')),
  http_status    integer check (http_status between 100 and 599),
  verified_at    timestamptz,
  expires_at     timestamptz,
  purged_at      timestamptz,
  created_at     timestamptz not null default now(),
  check (kind = 'production' or expires_at is not null),
  check ((kind = 'demo') = (provider = 'shared_static'))      -- démo : hébergement mutualisé ; production : projet du client
);
create index deployments_site_config_idx on agency.deployments (site_config_id);

-- Messages : l'agent n'écrit que des brouillons. Approbation et envoi sont des actes humains,
-- imposés par un déclencheur (migration 6).
create table agency.messages (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references agency.businesses(id) on delete cascade,
  channel       text not null check (channel in ('whatsapp', 'email', 'phone_script')),
  direction     text not null check (direction in ('outbound', 'inbound')),
  body          text not null check (length(btrim(body)) > 0),
  language      text not null default 'fr',
  status        text not null default 'draft' check (status in ('draft', 'approved', 'sent_manually', 'received', 'rejected')),
  linter_report jsonb not null default '{}'::jsonb,           -- résultat du contrôle de conformité
  approved_by   uuid,
  approved_at   timestamptz,
  sent_at       timestamptz,
  created_at    timestamptz not null default now(),
  check ((direction = 'inbound') = (status = 'received')),
  check (status not in ('approved', 'sent_manually') or (approved_by is not null and approved_at is not null)),
  check (status <> 'sent_manually' or sent_at is not null)
);
create index messages_business_idx on agency.messages (business_id, created_at desc);

create table agency.tasks (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references agency.businesses(id) on delete cascade,
  kind        text not null check (kind in ('follow_up', 'review_message', 'confirm_payment', 'collect_content', 'other')),
  due_at      timestamptz not null,
  status      text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  note        text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index tasks_business_idx on agency.tasks (business_id);
create index tasks_open_due_idx on agency.tasks (due_at) where status = 'open';
create trigger tasks_touch before update on agency.tasks
  for each row execute function agency.touch_updated_at();
