-- Migration 4/7 : accords, paiements, clients, paquets et projets de production.
--
-- Les enregistrements financiers ne disparaissent jamais en cascade : `on delete restrict`
-- partout. Les montants sont en GNF, entiers (pas de sous-unité utilisée).

create table agency.deals (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references agency.businesses(id) on delete restrict,
  package_type        text not null check (package_type in ('static', 'dynamic')),
  requires_database   boolean generated always as (package_type = 'dynamic') stored,
  features            text[] not null default '{}',           -- fonctionnalités vendues (justifient un Supabase)
  price_gnf           bigint not null check (price_gnf > 0),  -- prix de création, domaine et frais fournisseurs exclus
  deposit_ratio       numeric(3, 2) not null default 0.50 check (deposit_ratio between 0.50 and 1.00),
  status              text not null default 'draft' check (status in ('draft', 'offered', 'accepted', 'cancelled')),
  accepted_at         timestamptz,
  acceptance_evidence text,                                    -- texte ou référence du message d'acceptation
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (status <> 'accepted' or (accepted_at is not null and acceptance_evidence is not null))
);
create index deals_business_idx on agency.deals (business_id);
-- Un seul accord actif par prospect.
create unique index deals_one_active_idx on agency.deals (business_id) where status in ('offered', 'accepted');
create trigger deals_touch before update on agency.deals
  for each row execute function agency.touch_updated_at();

create table agency.payments (
  id           uuid primary key default gen_random_uuid(),
  deal_id      uuid not null references agency.deals(id) on delete restrict,
  kind         text not null check (kind in ('deposit', 'balance', 'other')),
  provider     text not null check (provider in ('orange_money', 'mtn_momo', 'bank', 'cash')),
  provider_ref text not null check (length(btrim(provider_ref)) > 0),
  amount_gnf   bigint not null check (amount_gnf > 0),
  status       text not null default 'pending' check (status in ('pending', 'confirmed', 'rejected', 'refunded')),
  proof_url    text,
  confirmed_by uuid,
  confirmed_at timestamptz,
  created_at   timestamptz not null default now(),
  unique (provider, provider_ref),                              -- un même paiement ne compte jamais deux fois
  check (status not in ('confirmed', 'refunded') or (confirmed_by is not null and confirmed_at is not null))
);
create index payments_deal_idx on agency.payments (deal_id);
create index payments_confirmed_idx on agency.payments (deal_id) where status = 'confirmed';

create table agency.clients (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null unique references agency.businesses(id) on delete restrict,
  legal_name  text not null check (length(btrim(legal_name)) > 0),
  created_at  timestamptz not null default now()
);

create table agency.production_packages (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references agency.clients(id) on delete restrict,
  site_config_id      uuid not null references agency.site_configs(id) on delete restrict,
  template_version_id uuid not null references agency.template_versions(id) on delete restrict,
  sha256              char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),  -- empreinte vérifiée avant déploiement
  storage_path        text not null check (length(btrim(storage_path)) > 0),
  status              text not null default 'building' check (status in ('building', 'ready', 'failed', 'superseded')),
  checks              jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  unique (client_id, sha256)
);
create index production_packages_client_idx on agency.production_packages (client_id);
create index production_packages_site_config_idx on agency.production_packages (site_config_id);
create index production_packages_template_version_idx on agency.production_packages (template_version_id);

-- Projets de production : toujours dans les comptes du client. L'agence n'y stocke que des identifiants.
create table agency.production_projects (
  id                   uuid primary key default gen_random_uuid(),
  client_id            uuid not null references agency.clients(id) on delete restrict,
  package_id           uuid not null references agency.production_packages(id) on delete restrict,
  kind                 text not null check (kind in ('static', 'dynamic')),
  vercel_team_slug     text,
  vercel_project_id    text,
  supabase_project_ref text,
  domain               text check (domain = lower(domain)),
  staging_url          text check (staging_url ~ '^https://'),
  status               text not null default 'preparing' check (status in ('preparing', 'staging', 'live', 'delivered', 'suspended')),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  -- un site vitrine n'a jamais de base de données
  check (kind = 'dynamic' or supabase_project_ref is null)
);
create index production_projects_client_idx on agency.production_projects (client_id);
create index production_projects_package_idx on agency.production_projects (package_id);
create trigger production_projects_touch before update on agency.production_projects
  for each row execute function agency.touch_updated_at();
